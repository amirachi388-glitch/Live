import { useEffect, useRef } from 'react';

interface TvFocusRingProps {
  target: HTMLElement | null;
  visible: boolean;
  version: number;
}

/**
 * 120fps tvOS Flying Focus Ring:
 * Single fixed compositor layer that glides smoothly between focused TV buttons
 * via `transform: translate3d(x, y, 0)` with pearl hairline border and subtle dawn-blue aura.
 */
export function TvFocusRing({ target, visible, version }: TvFocusRingProps) {
  const ringRef = useRef<HTMLDivElement | null>(null);
  const hasPositionedRef = useRef(false);

  useEffect(() => {
    const ring = ringRef.current;
    if (!ring) return;

    if (!visible || !target) {
      ring.style.opacity = '0';
      hasPositionedRef.current = false;
      return;
    }

    const syncGeometry = (instant = false) => {
      if (!ring || !target) return;
      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        ring.style.opacity = '0';
        return;
      }

      // Compensate cleanly for focused button's subtle 1.05 scale so ring hugs outer contour
      const pad = 4;
      const x = rect.left - pad;
      const y = rect.top - pad;
      const w = rect.width + pad * 2;
      const h = rect.height + pad * 2;
      const computedRadius = window.getComputedStyle(target).borderRadius || '16px';
      const numericRadius = Number.parseFloat(computedRadius);
      const radius = Number.isFinite(numericRadius) ? `${numericRadius + 3}px` : '18px';

      if (instant || !hasPositionedRef.current) {
        ring.style.transition = 'opacity 160ms ease';
      } else {
        ring.style.transition =
          'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), width 220ms cubic-bezier(0.22, 1, 0.36, 1), height 220ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease';
      }

      ring.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      ring.style.width = `${w.toFixed(1)}px`;
      ring.style.height = `${h.toFixed(1)}px`;
      ring.style.borderRadius = radius;
      ring.style.opacity = '1';
      hasPositionedRef.current = true;
    };

    syncGeometry(!hasPositionedRef.current);

    // Re-sync after focused button's 180ms scale(1.05) settles and on viewport resize
    const settleTimer = window.setTimeout(() => syncGeometry(false), 195);
    const onResize = () => syncGeometry(true);
    window.addEventListener('resize', onResize);

    return () => {
      window.clearTimeout(settleTimer);
      window.removeEventListener('resize', onResize);
    };
  }, [target, visible, version]);

  return (
    <div
      ref={ringRef}
      aria-hidden="true"
      data-testid="tv-focus-ring"
      className="pointer-events-none fixed top-0 left-0 z-[100] will-change-transform"
      style={{
        opacity: 0,
        border: '2px solid rgba(245, 245, 247, 0.92)',
        boxShadow: '0 0 24px rgba(122, 184, 255, 0.35)',
      }}
    />
  );
}
