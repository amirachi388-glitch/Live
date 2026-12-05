export interface SpringState {
  value: number;
  velocity: number;
}

export interface SpringConfig {
  stiffness: number;
  damping: number;
  precision?: number;
}

/**
 * Deterministic semi-implicit Euler spring step for 120fps physics loops.
 * Clamps dt so tab-switching never causes explosive instability.
 */
export function stepSpring(
  state: SpringState,
  target: number,
  dtSec: number,
  config: SpringConfig
): { value: number; velocity: number; settled: boolean } {
  const clampedDt = Math.min(Math.max(dtSec, 0.001), 0.032);
  const precision = config.precision ?? 0.002;

  const displacement = state.value - target;
  const springForce = -config.stiffness * displacement;
  const dampingForce = -config.damping * state.velocity;
  const acceleration = springForce + dampingForce;

  const nextVelocity = state.velocity + acceleration * clampedDt;
  const nextValue = state.value + nextVelocity * clampedDt;

  const settled =
    Math.abs(nextValue - target) <= precision && Math.abs(nextVelocity) <= precision * 10;

  if (settled) {
    return { value: target, velocity: 0, settled: true };
  }

  return { value: nextValue, velocity: nextVelocity, settled: false };
}

/**
 * Soft-clamped vertical rubber-band bend for the Elastic Silk Scrubber.
 * Produces smooth asymptotic resistance as the finger moves vertically away from the rail.
 */
export function computeSilkBend(deltaY: number, maxBend = 28): number {
  const sign = deltaY < 0 ? -1 : 1;
  const abs = Math.abs(deltaY);
  return sign * maxBend * (1 - Math.exp(-abs / (maxBend * 1.45)));
}

/**
 * Snaps a normalized ratio [0, 1] to the nearest discrete notch index.
 */
export function snapToNotchIndex(ratio: number, notchCount: number): number {
  if (notchCount <= 1) return 0;
  const clamped = Math.min(1, Math.max(0, ratio));
  return Math.round(clamped * (notchCount - 1));
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
