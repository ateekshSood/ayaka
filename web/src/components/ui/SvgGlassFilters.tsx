"use client";

/**
 * Shared SVG displacement filters for liquid-glass refraction on desktop.
 * Hidden visually with zero layout footprint.
 */
export function SvgGlassFilters() {
  return (
    <svg
      aria-hidden="true"
      width="0"
      height="0"
      className="pointer-events-none fixed top-0 left-0"
    >
      <defs>
        <filter
          id="liquid-glass-refract"
          x="-5%"
          y="-5%"
          width="110%"
          height="110%"
          colorInterpolationFilters="sRGB"
        >
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.011 0.015"
            numOctaves="2"
            seed="7"
            result="noise"
          />
          <feGaussianBlur in="noise" stdDeviation="2.5" result="smoothNoise" />
          <feDisplacementMap
            in="SourceGraphic"
            in2="smoothNoise"
            scale="18"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>

        <filter
          id="cursor-lens-refract"
          x="-20%"
          y="-20%"
          width="140%"
          height="140%"
          colorInterpolationFilters="sRGB"
        >
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.025"
            numOctaves="1"
            seed="3"
            result="lensNoise"
          />
          <feGaussianBlur in="lensNoise" stdDeviation="2" result="softLens" />
          <feDisplacementMap
            in="SourceGraphic"
            in2="softLens"
            scale="14"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
    </svg>
  );
}
