"use client";

export interface RollLabelProps {
  children: string;
}

/**
 * Hover roll text label (0.7s cubic-bezier(.16, 1, .3, 1)):
 * primary copy rolls upward while an identical copy rolls in from below.
 */
export function RollLabel({ children }: RollLabelProps) {
  return (
    <span className="roll-link-viewport">
      <span className="roll-link-track">
        <span>{children}</span>
        <span aria-hidden="true" className="roll-link-copy">
          {children}
        </span>
      </span>
    </span>
  );
}
