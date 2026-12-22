"use client";

import { useEffect, useState } from "react";

export interface ViewportMetrics {
  width: number;
  height: number;
  isDesktop: boolean;
  /** True when the on-screen keyboard is likely open on touch devices. */
  keyboardOffset: number;
  /** Visual viewport height (tracks soft keyboard on mobile Safari/Chrome). */
  visualHeight: number;
}

const DEFAULT_METRICS: ViewportMetrics = {
  width: 1440,
  height: 900,
  isDesktop: true,
  keyboardOffset: 0,
  visualHeight: 900,
};

export function useViewport(): ViewportMetrics {
  const [metrics, setMetrics] = useState<ViewportMetrics>(DEFAULT_METRICS);

  useEffect(() => {
    const update = () => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      const vv = window.visualViewport;
      const visualHeight = vv ? Math.round(vv.height) : height;
      const offsetTop = vv ? Math.round(vv.offsetTop) : 0;
      const keyboardOffset = Math.max(0, height - visualHeight - offsetTop);

      setMetrics({
        width,
        height,
        isDesktop: width >= 1024,
        keyboardOffset,
        visualHeight,
      });
    };

    update();
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);

    return () => {
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, []);

  return metrics;
}
