export type SpatialDirection = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

export interface SpatialRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SpatialCandidate<T = unknown> {
  item: T;
  rect: SpatialRect;
}

function getCenter(rect: SpatialRect): { cx: number; cy: number } {
  return {
    cx: rect.left + rect.width / 2,
    cy: rect.top + rect.height / 2,
  };
}

/**
 * RTL-safe visual geometry search for TV D-pad spatial navigation.
 * Always navigates by true visual screen coordinates:
 * - ArrowRight => strictly greater X
 * - ArrowLeft  => strictly smaller X
 * - ArrowDown  => strictly greater Y
 * - ArrowUp    => strictly smaller Y
 * Uses weighted axis distance (`primaryAxisDist + secondaryAxisDist * 2.5`)
 * to strongly prefer straight alignment on the active axis.
 */
export function findNearestSpatialCandidate<T>(
  currentRect: SpatialRect,
  candidates: SpatialCandidate<T>[],
  direction: SpatialDirection
): T | null {
  const { cx: currX, cy: currY } = getCenter(currentRect);
  const EPSILON = 2;

  let bestItem: T | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    if (candidate.rect.width <= 0 || candidate.rect.height <= 0) continue;

    const { cx, cy } = getCenter(candidate.rect);
    const dx = cx - currX;
    const dy = cy - currY;

    let primary = 0;
    let secondary = 0;

    switch (direction) {
      case 'ArrowRight':
        if (dx <= EPSILON) continue;
        primary = dx;
        secondary = Math.abs(dy);
        break;
      case 'ArrowLeft':
        if (dx >= -EPSILON) continue;
        primary = -dx;
        secondary = Math.abs(dy);
        break;
      case 'ArrowDown':
        if (dy <= EPSILON) continue;
        primary = dy;
        secondary = Math.abs(dx);
        break;
      case 'ArrowUp':
        if (dy >= -EPSILON) continue;
        primary = -dy;
        secondary = Math.abs(dx);
        break;
    }

    const score = primary + secondary * 2.5;
    if (score < bestScore) {
      bestScore = score;
      bestItem = candidate.item;
    }
  }

  return bestItem;
}

export function getEdgeBumpVector(direction: SpatialDirection): { x: number; y: number } {
  switch (direction) {
    case 'ArrowRight':
      return { x: 4, y: 0 };
    case 'ArrowLeft':
      return { x: -4, y: 0 };
    case 'ArrowDown':
      return { x: 0, y: 4 };
    case 'ArrowUp':
      return { x: 0, y: -4 };
  }
}
