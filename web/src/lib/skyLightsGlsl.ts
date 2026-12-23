/**
 * Shared analytical GLSL midnight gradient + 8 rearranging city bokeh lights.
 * Evaluated directly by both SkyBackdrop and HeroType3D so the glass letters
 * refract the moving lights with ZERO extra render pass and ZERO background FBO.
 */
export const SKY_LIGHTS_GLSL = /* glsl */ `
  float ayakaBokeh(vec2 p, vec2 center, float radius, float softness) {
    float d = length(p - center);
    return smoothstep(radius + softness, radius * 0.12, d);
  }

  vec2 ayakaBeatPos(vec2 b1, vec2 b2, vec2 b3, float b) {
    if (b <= 0.5) {
      return mix(b1, b2, smoothstep(0.0, 1.0, b * 2.0));
    }
    return mix(b2, b3, smoothstep(0.0, 1.0, (b - 0.5) * 2.0));
  }

  vec2 ayakaApplyNudge(vec2 pos, vec2 anchor, float nudge) {
    vec2 dir = pos - anchor;
    float len = max(length(dir), 0.06);
    return pos + normalize(dir) * nudge * (0.045 + 0.055 * smoothstep(0.0, 0.35, len));
  }

  // Two unrelated-period sines per axis (~15-40s periods) so each light wanders
  // smoothly on its own path. Zero offset at time = 0 (prefers-reduced-motion).
  vec2 ayakaWander(
    float time,
    float wx1, float wx2,
    float wy1, float wy2,
    float phx1, float phx2,
    float phy1, float phy2,
    vec2 amp
  ) {
    float ox = 0.62 * (sin(time * wx1 + phx1) - sin(phx1))
             + 0.38 * (sin(time * wx2 + phx2) - sin(phx2));
    float oy = 0.62 * (sin(time * wy1 + phy1) - sin(phy1))
             + 0.38 * (sin(time * wy2 + phy2) - sin(phy2));
    return vec2(ox, oy) * amp;
  }

  vec3 evalMidnightSky(
    vec2 uv,
    vec3 edgeColor,
    vec3 centerColor,
    float cityIntensity,
    float beat,
    float time,
    float clickNudge
  ) {
    float b3 = smoothstep(0.55, 1.0, beat);
    vec3 centerCol = mix(centerColor, centerColor * 1.18 + vec3(0.015, 0.022, 0.045), b3);

    vec2 radial = vec2(uv.x / 0.48, (uv.y - 0.01) / 0.32);
    float dist = clamp(length(radial) * 0.88, 0.0, 1.0);
    vec3 col = mix(centerCol, edgeColor, smoothstep(0.0, 1.0, dist));

    float horizon = smoothstep(0.08, -0.24, uv.y) * mix(0.14, 0.22, b3);
    col = mix(col, vec3(0.09, 0.14, 0.26), horizon);

    vec2 anchor = vec2(0.0, 0.02);
    vec3 lights = vec3(0.0);
    float b3LightBoost = mix(1.0, 1.48, b3);

    // Periods roughly 15s to 40s (omega = 2*pi / period)
    vec2 p0 = ayakaBeatPos(vec2(-0.24, 0.02), vec2(-0.24, 0.09), vec2(-0.18, -0.10), beat);
    p0 += ayakaWander(time, 0.39, 0.18, 0.27, 0.16, 0.2, 1.7, 0.9, 2.8, vec2(0.068, 0.042));
    lights += vec3(1.0, 0.48, 0.42) * 0.24 * ayakaBokeh(uv, ayakaApplyNudge(p0, anchor, clickNudge), 0.052, 0.105);

    vec2 p1 = ayakaBeatPos(vec2(-0.14, 0.05), vec2(-0.14, 0.16), vec2(-0.04, -0.08), beat);
    p1 += ayakaWander(time, 0.24, 0.41, 0.33, 0.17, 1.4, 3.6, 2.1, 0.5, vec2(0.072, 0.044));
    lights += vec3(0.37, 0.84, 0.82) * 0.23 * ayakaBokeh(uv, ayakaApplyNudge(p1, anchor, clickNudge), 0.06, 0.115);

    vec2 p2 = ayakaBeatPos(vec2(-0.04, -0.06), vec2(-0.03, 0.19), vec2(0.08, -0.11), beat);
    p2 += ayakaWander(time, 0.35, 0.16, 0.21, 0.37, 2.7, 0.4, 1.3, 4.1, vec2(0.074, 0.042));
    lights += vec3(0.40, 0.56, 0.94) * 0.21 * ayakaBokeh(uv, ayakaApplyNudge(p2, anchor, clickNudge), 0.068, 0.125);

    vec2 p3 = ayakaBeatPos(vec2(0.11, 0.03), vec2(0.09, 0.17), vec2(0.19, -0.06), beat);
    p3 += ayakaWander(time, 0.19, 0.38, 0.31, 0.22, 4.2, 1.1, 3.4, 0.8, vec2(0.066, 0.040));
    lights += vec3(1.0, 0.78, 0.66) * 0.21 * ayakaBokeh(uv, ayakaApplyNudge(p3, anchor, clickNudge), 0.054, 0.105);

    vec2 p4 = ayakaBeatPos(vec2(0.22, 0.04), vec2(0.20, 0.11), vec2(0.27, -0.03), beat);
    p4 += ayakaWander(time, 0.32, 0.17, 0.26, 0.39, 0.8, 2.9, 4.5, 1.6, vec2(0.070, 0.045));
    lights += vec3(0.37, 0.84, 0.82) * 0.25 * ayakaBokeh(uv, ayakaApplyNudge(p4, anchor, clickNudge), 0.066, 0.12);

    vec2 p5 = ayakaBeatPos(vec2(0.31, -0.07), vec2(0.27, 0.01), vec2(0.35, -0.11), beat);
    p5 += ayakaWander(time, 0.28, 0.42, 0.18, 0.34, 3.1, 5.0, 0.3, 2.4, vec2(0.064, 0.038));
    lights += vec3(1.0, 0.50, 0.42) * 0.20 * ayakaBokeh(uv, ayakaApplyNudge(p5, anchor, clickNudge), 0.048, 0.10);

    vec2 p6 = ayakaBeatPos(vec2(-0.34, 0.06), vec2(-0.28, -0.02), vec2(-0.27, -0.02), beat);
    p6 += ayakaWander(time, 0.22, 0.36, 0.29, 0.16, 5.3, 2.2, 1.8, 3.9, vec2(0.062, 0.040));
    lights += vec3(0.60, 0.74, 0.96) * 0.15 * ayakaBokeh(uv, ayakaApplyNudge(p6, anchor, clickNudge), 0.052, 0.105);

    vec2 p7 = ayakaBeatPos(vec2(0.16, 0.08), vec2(0.14, 0.06), vec2(0.14, 0.04), beat);
    p7 += ayakaWander(time, 0.37, 0.20, 0.23, 0.40, 1.9, 4.4, 2.9, 5.2, vec2(0.070, 0.042));
    lights += vec3(0.38, 0.62, 0.92) * 0.19 * ayakaBokeh(uv, ayakaApplyNudge(p7, anchor, clickNudge), 0.072, 0.125);

    col += lights * cityIntensity * b3LightBoost;
    return max(col, vec3(0.0));
  }
`;

export interface SkyStateSnapshot {
  edgeR: number;
  edgeG: number;
  edgeB: number;
  centerR: number;
  centerG: number;
  centerB: number;
  cityIntensity: number;
  beat: number;
  time: number;
  pointerX: number;
  pointerY: number;
  clickNudge: number;
}
