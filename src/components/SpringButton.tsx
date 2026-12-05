import { useCallback, useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { stepSpring } from '../utils/physics';
import { triggerHaptic } from '../utils/media';

interface SpringButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  pressScale?: number;
  recoilX?: number;
  hapticMs?: number;
}

/**
 * 120fps spring-physics button using Refs + requestAnimationFrame (transform only).
 * Supports central pulse (scale 0.92 -> 1) and horizontal seek recoil (-10s / +10s).
 */
export function SpringButton({
  children,
  pressScale = 0.92,
  recoilX = 0,
  hapticMs = 6,
  onClick,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  className = '',
  disabled,
  ...rest
}: SpringButtonProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const physRef = useRef({
    scale: 1,
    scaleVel: 0,
    targetScale: 1,
    tx: 0,
    txVel: 0,
    targetTx: 0,
    rafId: 0,
    lastTime: 0,
  });

  const schedule = useCallback(() => {
    const p = physRef.current;
    if (p.rafId !== 0) return;
    p.lastTime = performance.now();

    const tick = (now: number) => {
      const dt = (now - p.lastTime) / 1000;
      p.lastTime = now;

      const sStep = stepSpring({ value: p.scale, velocity: p.scaleVel }, p.targetScale, dt, {
        stiffness: 520,
        damping: 22,
        precision: 0.002,
      });
      p.scale = sStep.value;
      p.scaleVel = sStep.velocity;

      const xStep = stepSpring({ value: p.tx, velocity: p.txVel }, p.targetTx, dt, {
        stiffness: 460,
        damping: 20,
        precision: 0.08,
      });
      p.tx = xStep.value;
      p.txVel = xStep.velocity;

      if (btnRef.current) {
        btnRef.current.style.transform = `translate3d(${p.tx.toFixed(2)}px, 0, 0) scale(${p.scale.toFixed(
          4
        )})`;
      }

      if (!sStep.settled || !xStep.settled) {
        p.rafId = requestAnimationFrame(tick);
      } else {
        p.rafId = 0;
      }
    };

    p.rafId = requestAnimationFrame(tick);
  }, []);

  useEffect(() => {
    return () => {
      if (physRef.current.rafId !== 0) {
        cancelAnimationFrame(physRef.current.rafId);
      }
    };
  }, []);

  const handleDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!disabled) {
      physRef.current.targetScale = pressScale;
      if (recoilX !== 0) {
        physRef.current.targetTx = recoilX;
      }
      if (hapticMs > 0) triggerHaptic(hapticMs);
      schedule();
    }
    onPointerDown?.(e);
  };

  const handleRelease = (e: React.PointerEvent<HTMLButtonElement>) => {
    physRef.current.targetScale = 1;
    physRef.current.targetTx = 0;
    schedule();
    onPointerUp?.(e);
  };

  const handleLeave = (e: React.PointerEvent<HTMLButtonElement>) => {
    physRef.current.targetScale = 1;
    physRef.current.targetTx = 0;
    schedule();
    onPointerLeave?.(e);
  };

  const handleCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    physRef.current.targetScale = 1;
    physRef.current.targetTx = 0;
    schedule();
    onPointerCancel?.(e);
  };

  return (
    <button
      ref={btnRef}
      type={rest.type ?? 'button'}
      disabled={disabled}
      onClick={onClick}
      onPointerDown={handleDown}
      onPointerUp={handleRelease}
      onPointerLeave={handleLeave}
      onPointerCancel={handleCancel}
      className={`will-change-transform ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
