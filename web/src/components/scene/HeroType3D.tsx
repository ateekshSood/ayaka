"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { type MutableRefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  Color,
  DataTexture,
  type Group,
  LinearFilter,
  type Mesh,
  RGBAFormat,
  type ShaderMaterial,
  UnsignedByteType,
  Vector2,
} from "three";
import { mapHoldThenMove, readDevMotion } from "@/lib/motion";
import { SKY_LIGHTS_GLSL, type SkyStateSnapshot } from "@/lib/skyLightsGlsl";
import type { AvatarState } from "@/lib/types";
import type { AvatarMetrics } from "./avatarTypes";

const LETTERS = ["A", "y", "a", "k", "a"] as const;

interface LetterGlyphData {
  char: string;
  texture: DataTexture;
  aspect: number;
  advance: number;
}

/**
 * Generates a crisp alpha + rounded dome height + gradient normal map for one
 * Shippori Mincho glyph using separable box blurs.
 */
function buildGlassGlyph(char: string, fontReady: boolean): LetterGlyphData {
  const texH = 256;
  const family = fontReady ? '"Shippori Mincho", Georgia, serif' : "Georgia, serif";
  const fontSize = 194;
  const pad = 28;

  const measCanvas = document.createElement("canvas");
  measCanvas.width = 64;
  measCanvas.height = 64;
  const mctx = measCanvas.getContext("2d");
  let advancePx = 120;
  let leftPad = 14;
  let rightPad = 14;
  if (mctx) {
    mctx.font = `600 ${fontSize}px ${family}`;
    const m = mctx.measureText(char);
    advancePx = Math.max(40, m.width);
    leftPad = Math.max(0, m.actualBoundingBoxLeft ?? 0);
    rightPad = Math.max(0, m.actualBoundingBoxRight - m.width || 0);
  }

  const texW = Math.max(
    128,
    Math.min(384, Math.ceil(advancePx + leftPad + rightPad + pad * 2)),
  );
  const canvas = document.createElement("canvas");
  canvas.width = texW;
  canvas.height = texH;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, texW, texH);
    ctx.font = `600 ${fontSize}px ${family}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(char, texW * 0.5, texH * 0.5 + 6);
  }

  const img = ctx?.getImageData(0, 0, texW, texH);
  const src = img?.data ?? new Uint8ClampedArray(texW * texH * 4);
  const n = texW * texH;
  const alpha = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    alpha[i] = src[i * 4 + 3] / 255;
  }

  const blurPass = (input: Float32Array, radius: number): Float32Array => {
    const tmp = new Float32Array(n);
    const out = new Float32Array(n);
    const inv = 1 / (radius * 2 + 1);
    for (let y = 0; y < texH; y += 1) {
      const row = y * texW;
      let sum = 0;
      for (let x = -radius; x <= radius; x += 1) {
        sum += input[row + Math.max(0, Math.min(texW - 1, x))];
      }
      for (let x = 0; x < texW; x += 1) {
        tmp[row + x] = sum * inv;
        const xAdd = Math.min(texW - 1, x + radius + 1);
        const xSub = Math.max(0, x - radius);
        sum += input[row + xAdd] - input[row + xSub];
      }
    }
    for (let x = 0; x < texW; x += 1) {
      let sum = 0;
      for (let y = -radius; y <= radius; y += 1) {
        sum += tmp[Math.max(0, Math.min(texH - 1, y)) * texW + x];
      }
      for (let y = 0; y < texH; y += 1) {
        out[y * texW + x] = sum * inv;
        const yAdd = Math.min(texH - 1, y + radius + 1);
        const ySub = Math.max(0, y - radius);
        sum += tmp[yAdd * texW + x] - tmp[ySub * texW + x];
      }
    }
    return out;
  };

  let height = blurPass(alpha, 4);
  height = blurPass(height, 3);
  for (let i = 0; i < n; i += 1) {
    height[i] = Math.pow(Math.max(0, Math.min(1, height[i])), 0.62);
  }

  const data = new Uint8Array(n * 4);
  for (let y = 0; y < texH; y += 1) {
    const sy = texH - 1 - y;
    for (let x = 0; x < texW; x += 1) {
      const si = sy * texW + x;
      const xl = Math.max(0, x - 1);
      const xr = Math.min(texW - 1, x + 1);
      const yd = Math.max(0, sy + 1 < texH ? sy + 1 : texH - 1);
      const yu = Math.max(0, sy - 1);

      const gx = (height[sy * texW + xr] - height[sy * texW + xl]) * 5.8;
      const gy = (height[yu * texW + x] - height[yd * texW + x]) * 5.8;
      const invLen = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const nx = -gx * invLen;
      const ny = -gy * invLen;

      const di = (y * texW + x) * 4;
      data[di] = Math.round(Math.max(0, Math.min(255, (nx * 0.5 + 0.5) * 255)));
      data[di + 1] = Math.round(Math.max(0, Math.min(255, (ny * 0.5 + 0.5) * 255)));
      data[di + 2] = Math.round(Math.max(0, Math.min(255, height[si] * 255)));
      data[di + 3] = Math.round(Math.max(0, Math.min(255, alpha[si] * 255)));
    }
  }

  const texture = new DataTexture(data, texW, texH, RGBAFormat, UnsignedByteType);
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;

  return {
    char,
    texture,
    aspect: texW / texH,
    advance: advancePx / texH,
  };
}

const VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

/**
 * Analytical liquid-glass letter shader:
 * - ZERO extra render pass / ZERO background FBO texture fetches
 * - Evaluates the exact same 8 city bokeh lights directly in ALU with optical RGB split
 * - Reduced 5-tap blur (center + 4 cross) instead of 9-tap
 */
const FRAG = /* glsl */ `
  uniform sampler2D uGlyph;
  uniform vec3 uEdgeColor;
  uniform vec3 uCenterColor;
  uniform float uCityIntensity;
  uniform float uBeat;
  uniform float uTime;
  uniform float uClickNudge;
  uniform vec2 uPointer;
  uniform float uUseRefraction;
  uniform float uOpacity;
  uniform float uBlur;
  varying vec2 vUv;
  varying vec3 vWorldPos;

  ${SKY_LIGHTS_GLSL}

  float sampleBlurredAlpha5(vec2 uv, float r) {
    float a = texture2D(uGlyph, uv).a * 0.36;
    a += texture2D(uGlyph, uv + vec2(r, 0.0)).a * 0.16;
    a += texture2D(uGlyph, uv - vec2(r, 0.0)).a * 0.16;
    a += texture2D(uGlyph, uv + vec2(0.0, r)).a * 0.16;
    a += texture2D(uGlyph, uv - vec2(0.0, r)).a * 0.16;
    return a;
  }

  void main() {
    vec4 g = texture2D(uGlyph, vUv);
    float blurPx = uBlur * 0.032;
    float alpha = uBlur > 0.005 ? sampleBlurredAlpha5(vUv, blurPx) : g.a;
    if (alpha < 0.008) discard;

    vec2 nxy = (g.rg - 0.5) * 2.0;
    float h = g.b;
    float nz = sqrt(max(0.02, 1.0 - dot(nxy, nxy)));
    vec3 N = normalize(vec3(nxy, nz));
    vec3 V = vec3(0.0, 0.0, 1.0);

    float fresnel = pow(clamp(1.0 - nz, 0.0, 1.0), 2.6);
    float thinRim = smoothstep(0.08, 0.62, fresnel) * smoothstep(0.95, 0.15, h);

    vec3 bgRefract;
    if (uUseRefraction > 0.5) {
      // Exact ray direction from camera through the letter fragment to the analytical sky
      vec3 ray = normalize(vWorldPos - cameraPosition);
      vec2 baseUv = ray.xy - uPointer * vec2(0.024, 0.014);
      vec2 offset = N.xy * (0.028 + 0.056 * fresnel);
      float disp = 0.016 * thinRim;

      // Single-pass analytical refraction with chromatic splitting at rim only
      vec2 uvG = baseUv + offset;
      float rC = evalMidnightSky(baseUv + offset * (1.0 + disp * 36.0), uEdgeColor, uCenterColor, uCityIntensity, uBeat, uTime, uClickNudge).r;
      vec3 mid = evalMidnightSky(uvG, uEdgeColor, uCenterColor, uCityIntensity, uBeat, uTime, uClickNudge);
      float bC = evalMidnightSky(baseUv + offset * (1.0 - disp * 36.0), uEdgeColor, uCenterColor, uCityIntensity, uBeat, uTime, uClickNudge).b;
      bgRefract = vec3(rC, mid.g, bC) * 2.45 + vec3(0.06, 0.085, 0.14);
    } else {
      bgRefract = mix(vec3(0.11, 0.16, 0.27), vec3(0.26, 0.36, 0.52), h * 0.45 + fresnel * 0.65);
    }

    vec3 col = mix(bgRefract, vec3(0.90, 0.94, 1.0), 0.09);

    vec3 teal = vec3(0.37, 0.84, 0.82);
    vec3 coral = vec3(1.0, 0.48, 0.42);
    vec3 rimTint = mix(teal, coral, clamp(N.x * 0.5 + 0.5, 0.0, 1.0));
    col += rimTint * thinRim * 0.72;

    vec3 L1 = normalize(vec3(-0.52 + uPointer.x * 0.35, 0.72 + uPointer.y * 0.25, 0.85));
    vec3 H1 = normalize(L1 + V);
    float spec1 = pow(max(0.0, dot(N, H1)), 42.0) * smoothstep(0.04, 0.42, fresnel);

    vec3 L2 = normalize(vec3(0.60 - uPointer.x * 0.25, -0.45, 0.8));
    vec3 H2 = normalize(L2 + V);
    float spec2 = pow(max(0.0, dot(N, H2)), 32.0) * smoothstep(0.04, 0.42, fresnel);

    float crispEdge = smoothstep(0.20, 0.66, fresnel) * 1.12;
    col += vec3(0.97, 0.98, 1.0) * (spec1 * 1.3 + spec2 * 0.68 + crispEdge);

    float finalAlpha = alpha * uOpacity * mix(0.68, 0.99, clamp(thinRim * 1.45 + crispEdge + spec1, 0.0, 1.0));
    gl_FragColor = vec4(col, clamp(finalAlpha, 0.0, 1.0));
  }
`;

export interface HeroType3DProps {
  avatarState: AvatarState;
  calm: boolean;
  isDesktop: boolean;
  lowPower: boolean;
  reducedMotion: boolean;
  smoothProgressRef: MutableRefObject<number>;
  pointerRef: MutableRefObject<{ x: number; y: number }>;
  skyStateRef: MutableRefObject<SkyStateSnapshot>;
  metrics: AvatarMetrics;
}

/**
 * Huge rounded liquid-glass "Ayaka" letters behind her.
 * - Zero FBO / zero extra render pass: evaluates city lights analytically in-shader
 * - Breaks up glyph Canvas2D generation across animation frames so loading never stalls
 * - Early-returns and hides completely when invisible (late Beat 2 & Beat 3)
 */
export function HeroType3D({
  avatarState,
  calm,
  isDesktop,
  lowPower,
  reducedMotion,
  smoothProgressRef,
  pointerRef,
  skyStateRef,
  metrics,
}: HeroType3DProps) {
  const { gl } = useThree();
  const groupRef = useRef<Group | null>(null);
  const meshRefs = useRef<Array<Mesh | null>>([]);
  const matRefs = useRef<Array<ShaderMaterial | null>>([]);
  const [glyphs, setGlyphs] = useState<LetterGlyphData[] | null>(null);

  const useRefraction = isDesktop && !lowPower;

  // Build the 5 glyphs one per animation frame after Shippori Mincho loads
  // so main-thread load time is broken cleanly into tiny chunks.
  useEffect(() => {
    let cancelled = false;
    const built: LetterGlyphData[] = [];

    const start = async () => {
      try {
        await document.fonts?.load('600 194px "Shippori Mincho"');
      } catch {
        // Fallback serif renders cleanly if font load rejects
      }
      if (cancelled) return;

      for (let i = 0; i < LETTERS.length; i += 1) {
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        if (cancelled) {
          for (const g of built) g.texture.dispose();
          return;
        }
        const glyph = buildGlassGlyph(LETTERS[i], true);
        gl.initTexture(glyph.texture);
        built.push(glyph);
      }

      if (!cancelled) {
        setGlyphs(built);
      }
    };

    void start();

    return () => {
      cancelled = true;
      for (const g of built) g.texture.dispose();
    };
  }, [gl]);

  const letterH = isDesktop ? 0.92 : 0.3;
  const tracking = isDesktop ? -0.025 : -0.008;

  const layout = useMemo(() => {
    if (!glyphs) return [];
    const advances = glyphs.map((g) => g.advance * letterH + tracking);
    const totalW = advances.reduce((a, b) => a + b, 0) - tracking;
    let cursor = -totalW * 0.5;
    const out: Array<{ char: string; planeW: number; planeH: number; baseX: number }> = [];
    for (let i = 0; i < glyphs.length; i += 1) {
      const g = glyphs[i];
      const w = g.advance * letterH;
      out.push({
        char: g.char,
        planeW: g.aspect * letterH,
        planeH: letterH,
        baseX: cursor + w * 0.5,
      });
      cursor += advances[i];
    }
    return out;
  }, [glyphs, letterH, tracking]);

  const uniformsList = useMemo(() => {
    if (!glyphs) return [];
    return glyphs.map((g) => ({
      uGlyph: { value: g.texture },
      uEdgeColor: { value: new Color("#06080F") },
      uCenterColor: { value: new Color("#121B30") },
      uCityIntensity: { value: 0.78 },
      uBeat: { value: 0 },
      uTime: { value: 0 },
      uClickNudge: { value: 0 },
      uPointer: { value: new Vector2(0, 0) },
      uUseRefraction: { value: useRefraction ? 1 : 0 },
      uOpacity: { value: 0.9 },
      uBlur: { value: 0 },
    }));
  }, [glyphs, useRefraction]);

  useFrame(() => {
    const group = groupRef.current;
    if (!group || !glyphs) return;

    const b = mapHoldThenMove(smoothProgressRef.current);
    const drift = Math.max(0, Math.min(1, b / 0.38));
    const fade = Math.max(0, 1 - Math.max(0, b - 0.02) / 0.34);
    const blur = drift * drift * 1.1;

    const baseOpacity = calm
      ? 0.78
      : avatarState === "awake"
        ? 0.96
        : 0.86;
    const opacity = fade * baseOpacity;

    if (opacity <= 0.01) {
      group.visible = false;
      return;
    }
    group.visible = true;

    let px = pointerRef.current.x;
    let py = pointerRef.current.y;
    if (process.env.NODE_ENV === "development") {
      const dm = readDevMotion();
      if (dm) {
        if (typeof dm.pointerX === "number") px = dm.pointerX;
        if (typeof dm.pointerY === "number") py = dm.pointerY;
      }
    }

    const snap = skyStateRef.current;
    const yBase = isDesktop ? metrics.headY - 0.05 : metrics.headTopY + 0.02;
    const depthX = reducedMotion ? 0 : px * 0.055;
    const depthY = reducedMotion ? 0 : py * 0.028;

    for (let i = 0; i < layout.length; i += 1) {
      const mesh = meshRefs.current[i];
      const mat = matRefs.current[i];
      const item = layout[i];
      const spreadDir = i - 2;

      if (mesh) {
        mesh.position.set(
          metrics.centerX +
            item.baseX +
            depthX +
            (reducedMotion ? 0 : spreadDir * drift * (isDesktop ? 0.14 : 0.07)),
          yBase +
            depthY +
            (reducedMotion
              ? 0
              : drift * 0.08 + Math.abs(spreadDir) * drift * 0.025),
          -0.96,
        );
      }

      if (mat) {
        mat.uniforms.uEdgeColor.value.setRGB(snap.edgeR, snap.edgeG, snap.edgeB);
        mat.uniforms.uCenterColor.value.setRGB(snap.centerR, snap.centerG, snap.centerB);
        mat.uniforms.uCityIntensity.value = snap.cityIntensity;
        mat.uniforms.uBeat.value = snap.beat;
        mat.uniforms.uTime.value = snap.time;
        mat.uniforms.uClickNudge.value = snap.clickNudge;
        mat.uniforms.uPointer.value.set(reducedMotion ? 0 : px, reducedMotion ? 0 : py);
        mat.uniforms.uUseRefraction.value = useRefraction ? 1 : 0;
        mat.uniforms.uOpacity.value = opacity;
        mat.uniforms.uBlur.value = reducedMotion ? 0 : blur;
      }
    }
  });

  if (!glyphs) return null;

  return (
    <group ref={groupRef} name="ayaka-glass-letters">
      {layout.map((item, i) => (
        <mesh
          key={`${item.char}-${i}`}
          ref={(el) => {
            meshRefs.current[i] = el;
          }}
          position={[metrics.centerX + item.baseX, metrics.headY - 0.06, -0.96]}
          renderOrder={-10}
        >
          <planeGeometry args={[item.planeW, item.planeH]} />
          <shaderMaterial
            ref={(el) => {
              matRefs.current[i] = el;
            }}
            vertexShader={VERT}
            fragmentShader={FRAG}
            uniforms={uniformsList[i]}
            transparent
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>
      ))}
    </group>
  );
}
