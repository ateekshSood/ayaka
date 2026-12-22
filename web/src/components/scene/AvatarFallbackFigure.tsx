"use client";

import type { AvatarFallbackFigureProps } from "./avatarTypes";

const REASON_CAPTION: Record<
  NonNullable<AvatarFallbackFigureProps["reason"]>,
  string
> = {
  "no-webgl": "2D fallback — WebGL unavailable",
  "context-lost": "2D fallback — graphics paused",
  "avatar-error": "2D fallback — avatar unavailable",
};

/**
 * Dark midnight silhouette shown only if WebGL or the VRM fails to load.
 * Includes a real clickable head button so Ayaka can still be woken without WebGL.
 */
export function AvatarFallbackFigure({
  avatarState,
  calm,
  isDesktop,
  reason,
  wakeError,
  mumble,
  onTapFace,
}: AvatarFallbackFigureProps) {
  const isAsleep = avatarState === "asleep" && !calm;
  const bg = calm
    ? "radial-gradient(ellipse 68% 62% at 50% 48%, #101726 0%, #06090e 100%)"
    : isAsleep
      ? "radial-gradient(ellipse 64% 58% at 50% 48%, #11192b 0%, #06080f 100%)"
      : "radial-gradient(ellipse 70% 62% at 50% 48%, #16223c 0%, #07090f 100%)";

  return (
    <div
      className="fixed inset-0 z-10 overflow-hidden"
      style={{ background: bg }}
    >
      {/* Subtle out-of-focus midnight city lights */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute rounded-full blur-[90px]"
        style={{
          left: "18%",
          top: "30%",
          width: 260,
          height: 260,
          background: "rgba(95, 214, 208, 0.14)",
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute rounded-full blur-[100px]"
        style={{
          right: "16%",
          top: "24%",
          width: 300,
          height: 300,
          background: "rgba(255, 122, 107, 0.12)",
        }}
      />

      <div
        aria-hidden="true"
        className="font-display pointer-events-none absolute left-1/2 -translate-x-1/2 text-center font-semibold tracking-tight text-[#eef2f8] select-none"
        style={{
          top: isDesktop ? "14%" : "12%",
          fontSize: isDesktop ? "clamp(120px, 22vw, 280px)" : "clamp(72px, 24vw, 130px)",
          opacity: isAsleep ? 0.2 : 0.28,
        }}
      >
        Ayaka
      </div>

      {/* Minimal midnight rim-lit silhouette */}
      <div className="pointer-events-none absolute bottom-0 left-1/2 h-[78vh] w-[57.5vh] -translate-x-1/2">
        <svg
          aria-hidden="true"
          viewBox="0 0 280 380"
          className="h-full w-full drop-shadow-[0_24px_60px_rgba(3,5,10,0.65)]"
          fill="none"
        >
          <path
            d="M74 140C64 190 58 260 66 310C92 328 188 328 214 310C222 260 216 190 206 140C198 76 172 48 140 48C108 48 82 76 74 140Z"
            fill="#2a222b"
            stroke="rgba(95,214,208,0.35)"
            strokeWidth="1.2"
          />
          <path
            d="M46 380C50 296 76 246 112 234L140 258L168 234C204 246 230 296 234 380H46Z"
            fill="#1b2235"
            stroke="rgba(95,214,208,0.28)"
            strokeWidth="1.1"
          />
          <rect x="128" y="196" width="24" height="40" rx="11" fill="#d9bcb3" />
          <ellipse cx="140" cy="146" rx="46" ry="52" fill="#f0d4ca" />
          {isAsleep ? (
            <>
              <path d="M112 146C117 152 125 152 130 146" stroke="#2c2026" strokeWidth="2.8" strokeLinecap="round" />
              <path d="M150 146C155 152 163 152 168 146" stroke="#2c2026" strokeWidth="2.8" strokeLinecap="round" />
            </>
          ) : (
            <>
              <ellipse cx="120" cy="144" rx="6.2" ry="7.4" fill="#2c2026" />
              <ellipse cx="160" cy="144" rx="6.2" ry="7.4" fill="#2c2026" />
              <circle cx="118" cy="141" r="2.2" fill="#EEF2F8" />
              <circle cx="158" cy="141" r="2.2" fill="#EEF2F8" />
            </>
          )}
          <path
            d="M84 136C84 88 108 62 140 62C172 62 196 88 196 136C188 118 178 104 166 96C166 112 162 124 152 132C148 116 144 106 138 96C132 114 124 126 114 132C110 116 106 106 102 98C94 110 88 122 84 136Z"
            fill="#35272d"
          />
        </svg>

        {/* Real accessible head hitbox matching the SVG face so fallback can be woken */}
        {onTapFace && (
          <button
            type="button"
            aria-label={
              avatarState === "awake"
                ? calm
                  ? "Ayaka"
                  : "Tap Ayaka"
                : avatarState === "stirring"
                  ? "Ayaka is waking up"
                  : "Wake Ayaka"
            }
            onClick={onTapFace}
            className="pointer-events-auto absolute top-[22%] left-[31%] h-[32%] w-[38%] rounded-full bg-transparent focus-visible:outline-2 focus-visible:outline-white"
          />
        )}

        {(wakeError || mumble) && (
          <p className="pointer-events-none absolute top-[14%] left-1/2 -translate-x-1/2 whitespace-nowrap text-xs tracking-wide text-[#eef2f8]/80">
            {wakeError ? "Couldn't wake her. Tap her to try again." : mumble}
          </p>
        )}
      </div>

      {reason && (
        <div className="pointer-events-none absolute top-5 left-5 text-xs text-[#9aa7bd]">
          {REASON_CAPTION[reason]}
        </div>
      )}
    </div>
  );
}

export default AvatarFallbackFigure;
