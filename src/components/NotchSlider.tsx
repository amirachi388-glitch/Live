import { useCallback, useEffect, useRef } from 'react';
import { clamp01, snapToNotchIndex, stepSpring } from '../utils/physics';
import { triggerHaptic } from '../utils/media';

interface NotchSliderProps {
  label: string;
  valueLabel: string;
  /** Normalized value in [0, 1] when continuous, or discrete index ratio */
  value: number;
  /** Optional discrete notch labels (e.g. ['0.75x', '1x', '1.25x', '1.5x', '2x']) */
  notches?: string[];
  disabled?: boolean;
  onChange: (nextRatio: number, notchIndex?: number) => void;
  ariaLabel?: string;
  testId?: string;
}

/**
 * 120fps Elastic Notch Slider:
 * - Supports continuous volume and discrete magnetic playback-speed notches
 * - Thumb stretches horizontally along drag velocity and snaps magnetically with haptic ticks
 * - Driven strictly via Refs + requestAnimationFrame (transform only, zero layout thrash)
 */
export function NotchSlider({
  label,
  valueLabel,
  value,
  notches,
  disabled = false,
  onChange,
  ariaLabel,
  testId,
}: NotchSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const isDiscrete = Boolean(notches && notches.length > 1);
  const notchCount = notches?.length ?? 0;

  const animRef = useRef({
    ratio: clamp01(value),
    displayRatio: clamp01(value),
    ratioVel: 0,
    stretch: 1,
    stretchVel: 0,
    targetStretch: 1,
    isDragging: false,
    pointerId: -1,
    lastNotchIdx: isDiscrete ? snapToNotchIndex(value, notchCount) : -1,
    lastTickBucket: Math.round(value * 20),
    rafId: 0,
    lastFrameTime: 0,
  });

  const applyVisuals = useCallback(() => {
    const s = animRef.current;
    const r = clamp01(s.displayRatio);
    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${r})`;
    }
    if (thumbRef.current && trackRef.current) {
      const trackWidth = trackRef.current.clientWidth || 240;
      const x = r * trackWidth;
      const sx = s.stretch;
      const sy = 1 / Math.sqrt(Math.max(0.75, sx));
      thumbRef.current.style.transform = `translate3d(${x}px, -50%, 0) translateX(-50%) scale(${sx.toFixed(
        3
      )}, ${sy.toFixed(3)})`;
    }
  }, []);

  const scheduleLoop = useCallback(() => {
    const s = animRef.current;
    if (s.rafId !== 0) return;
    s.lastFrameTime = performance.now();

    const tick = (now: number) => {
      const dt = (now - s.lastFrameTime) / 1000;
      s.lastFrameTime = now;

      const rStep = stepSpring(
        { value: s.displayRatio, velocity: s.ratioVel },
        s.ratio,
        dt,
        { stiffness: 520, damping: 34, precision: 0.0008 }
      );
      s.displayRatio = rStep.value;
      s.ratioVel = rStep.velocity;

      const sStep = stepSpring(
        { value: s.stretch, velocity: s.stretchVel },
        s.targetStretch,
        dt,
        { stiffness: 440, damping: 22, precision: 0.004 }
      );
      s.stretch = sStep.value;
      s.stretchVel = sStep.velocity;

      applyVisuals();

      if (s.isDragging || !rStep.settled || !sStep.settled) {
        s.rafId = requestAnimationFrame(tick);
      } else {
        s.rafId = 0;
      }
    };

    s.rafId = requestAnimationFrame(tick);
  }, [applyVisuals]);

  useEffect(() => {
    const s = animRef.current;
    if (!s.isDragging) {
      s.ratio = clamp01(value);
      if (isDiscrete) {
        s.lastNotchIdx = snapToNotchIndex(value, notchCount);
      }
      scheduleLoop();
    }
  }, [value, isDiscrete, notchCount, scheduleLoop]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    applyVisuals();
    const ro = new ResizeObserver(applyVisuals);
    ro.observe(track);
    return () => {
      ro.disconnect();
      if (animRef.current.rafId !== 0) {
        cancelAnimationFrame(animRef.current.rafId);
        animRef.current.rafId = 0;
      }
    };
  }, [applyVisuals]);

  const updateFromClientX = (clientX: number, commit = false) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const rawRatio = clamp01((clientX - rect.left) / Math.max(1, rect.width));
    const s = animRef.current;

    if (isDiscrete) {
      const idx = snapToNotchIndex(rawRatio, notchCount);
      const snappedRatio = idx / (notchCount - 1);
      // Slight magnetic pull feel between raw finger position and snapped notch while dragging
      s.ratio = commit ? snappedRatio : snappedRatio * 0.72 + rawRatio * 0.28;
      if (idx !== s.lastNotchIdx) {
        s.lastNotchIdx = idx;
        triggerHaptic(6);
        onChangeRef.current(snappedRatio, idx);
      } else if (commit) {
        onChangeRef.current(snappedRatio, idx);
      }
    } else {
      s.ratio = rawRatio;
      const bucket = Math.round(rawRatio * 20);
      if (bucket !== s.lastTickBucket) {
        s.lastTickBucket = bucket;
        triggerHaptic(3);
      }
      onChangeRef.current(rawRatio);
    }
    scheduleLoop();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const s = animRef.current;
    s.isDragging = true;
    s.pointerId = e.pointerId;
    s.targetStretch = 1.32;
    updateFromClientX(e.clientX, false);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = animRef.current;
    if (!s.isDragging || s.pointerId !== e.pointerId) return;
    updateFromClientX(e.clientX, false);
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = animRef.current;
    if (!s.isDragging || s.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    s.isDragging = false;
    s.pointerId = -1;
    s.targetStretch = 1;
    updateFromClientX(e.clientX, true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (isDiscrete) {
      const currentIdx = snapToNotchIndex(value, notchCount);
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = Math.min(notchCount - 1, currentIdx + 1);
        onChange(next / (notchCount - 1), next);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        const prev = Math.max(0, currentIdx - 1);
        onChange(prev / (notchCount - 1), prev);
      }
    } else {
      const step = 0.05;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        onChange(clamp01(value + step));
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        onChange(clamp01(value - step));
      }
    }
  };

  return (
    <div className="w-full">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-medium text-[#F5F5F7]/80">{label}</span>
        <span
          dir="ltr"
          className="font-mono-num text-sm font-semibold text-[#7AB8FF] tabular-nums"
        >
          {valueLabel}
        </span>
      </div>

      {/* LTR slider geometry so left=low, right=high */}
      <div
        dir="ltr"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value * 100)}
        aria-valuetext={valueLabel}
        data-testid={testId}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onKeyDown={handleKeyDown}
        className={`relative flex h-11 w-full touch-none items-center px-2 ${
          disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'
        }`}
      >
        <div
          ref={trackRef}
          className="relative h-1.5 w-full rounded-full bg-white/12"
        >
          {/* Filled active bar via scaleX (compositor only) */}
          <div
            ref={fillRef}
            className="absolute inset-0 origin-left rounded-full bg-[#7AB8FF] will-change-transform"
            style={{ transform: `scaleX(${clamp01(value)})` }}
          />

          {/* Discrete notch ticks */}
          {isDiscrete &&
            notches!.map((tick, idx) => {
              const pct = (idx / (notchCount - 1)) * 100;
              return (
                <span
                  key={tick}
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/25"
                  style={{ left: `${pct}%` }}
                />
              );
            })}

          {/* Elastic Pearl Thumb */}
          <div
            ref={thumbRef}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-0 h-5 w-5 rounded-full bg-[#F5F5F7] will-change-transform"
            style={{
              transform: 'translate3d(0, -50%, 0) translateX(-50%)',
            }}
          />
        </div>
      </div>

      {/* Interactive notch labels for 1-tap selection */}
      {isDiscrete && (
        <div dir="ltr" className="mt-1 flex items-center justify-between px-1">
          {notches!.map((tick, idx) => {
            const active = snapToNotchIndex(value, notchCount) === idx;
            return (
              <button
                key={tick}
                type="button"
                disabled={disabled}
                onClick={() => {
                  triggerHaptic(6);
                  onChange(idx / (notchCount - 1), idx);
                }}
                className={`min-h-[36px] min-w-[40px] rounded-lg px-1.5 font-mono-num text-xs font-medium tabular-nums transition-colors ${
                  active
                    ? 'text-[#7AB8FF]'
                    : 'text-[#F5F5F7]/45 hover:text-[#F5F5F7]/80'
                }`}
              >
                {tick}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
