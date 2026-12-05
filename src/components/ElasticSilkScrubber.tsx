import { useCallback, useEffect, useRef } from 'react';
import { clamp01, computeSilkBend, stepSpring } from '../utils/physics';
import { formatTime, triggerHaptic } from '../utils/media';

interface ElasticSilkScrubberProps {
  currentTime: number;
  duration: number;
  disabled?: boolean;
  onSeek: (seconds: number) => void;
}

/**
 * 120fps Elastic Silk Scrubber:
 * - Drawn on a high-DPI <canvas> via requestAnimationFrame + refs (zero 60/120Hz React setState)
 * - Bends vertically like a taut silk string toward the user's finger while dragging
 * - Rebounds with real damped spring oscillation on release
 * - Floating preview time bubble follows finger via GPU translate3d
 */
export function ElasticSilkScrubber({
  currentTime,
  duration,
  disabled = false,
  onSeek,
}: ElasticSilkScrubberProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const bubbleTimeRef = useRef<HTMLSpanElement | null>(null);
  const elapsedRef = useRef<HTMLSpanElement | null>(null);
  const totalRef = useRef<HTMLSpanElement | null>(null);

  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;

  const stateRef = useRef({
    ratio: 0,
    displayRatio: 0,
    ratioVel: 0,
    bendY: 0,
    bendVel: 0,
    targetBendY: 0,
    thumbScale: 1,
    thumbScaleVel: 0,
    targetThumbScale: 1,
    isDragging: false,
    pointerId: -1,
    duration: 0,
    width: 300,
    height: 76,
    rafId: 0,
    lastFrameTime: 0,
    lastSeekSentAt: 0,
  });

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const s = stateRef.current;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = s.width;
    const h = s.height;

    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const padX = 16;
    const trackW = Math.max(10, w - padX * 2);
    const midY = h * 0.54;
    const thumbX = padX + s.displayRatio * trackW;
    const controlY = midY + s.bendY;

    // 1. Background rail (bent smoothly by silk physics)
    ctx.beginPath();
    ctx.moveTo(padX, midY);
    ctx.quadraticCurveTo(thumbX, controlY, padX + trackW, midY);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = s.isDragging ? 4.5 : 3.5;
    ctx.lineCap = 'round';
    ctx.stroke();

    // 2. Active played silk cord (from left start to thumb along the exact quadratic curve)
    // Approximate active segment cleanly from left edge through deformed midpoint
    const activeMidX = padX + (thumbX - padX) * 0.5;
    const activeCtrlY = midY + s.bendY * 0.55;
    const thumbY = midY + s.bendY * 0.5;

    ctx.beginPath();
    ctx.moveTo(padX, midY);
    ctx.quadraticCurveTo(activeMidX, activeCtrlY, thumbX, thumbY);
    const grad = ctx.createLinearGradient(padX, midY, padX + trackW, midY);
    grad.addColorStop(0, '#7AB8FF');
    grad.addColorStop(1, '#F5F5F7');
    ctx.strokeStyle = disabled ? 'rgba(255,255,255,0.28)' : grad;
    ctx.lineWidth = s.isDragging ? 5 : 4;
    ctx.lineCap = 'round';
    ctx.stroke();

    // 3. Tactile Pearl Thumb
    const baseRadius = 7.5;
    const radius = baseRadius * s.thumbScale;
    ctx.beginPath();
    ctx.arc(thumbX, thumbY, radius, 0, Math.PI * 2);
    ctx.fillStyle = disabled ? 'rgba(245,245,247,0.45)' : '#F5F5F7';
    ctx.fill();

    // Subtle dawn-blue inner core when dragging
    if (s.thumbScale > 1.05) {
      ctx.beginPath();
      ctx.arc(thumbX, thumbY, radius * 0.38, 0, Math.PI * 2);
      ctx.fillStyle = '#7AB8FF';
      ctx.fill();
    }

    ctx.restore();

    // Update preview time bubble strictly via GPU transform/opacity
    if (bubbleRef.current) {
      const clampedX = Math.min(w - 42, Math.max(42, thumbX));
      const bubbleY = Math.min(10, s.bendY * 0.25);
      bubbleRef.current.style.transform = `translate3d(${clampedX}px, ${bubbleY}px, 0) translateX(-50%) scale(${
        s.isDragging ? 1 : 0.88
      })`;
      bubbleRef.current.style.opacity = s.isDragging ? '1' : '0';
    }
  }, [disabled]);

  const scheduleLoop = useCallback(() => {
    const s = stateRef.current;
    if (s.rafId !== 0) return;
    s.lastFrameTime = performance.now();

    const tick = (now: number) => {
      const dt = (now - s.lastFrameTime) / 1000;
      s.lastFrameTime = now;

      const bendStep = stepSpring(
        { value: s.bendY, velocity: s.bendVel },
        s.targetBendY,
        dt,
        { stiffness: s.isDragging ? 420 : 280, damping: s.isDragging ? 28 : 16, precision: 0.08 }
      );
      s.bendY = bendStep.value;
      s.bendVel = bendStep.velocity;

      const ratioStep = stepSpring(
        { value: s.displayRatio, velocity: s.ratioVel },
        s.ratio,
        dt,
        { stiffness: 520, damping: 36, precision: 0.0005 }
      );
      s.displayRatio = ratioStep.value;
      s.ratioVel = ratioStep.velocity;

      const scaleStep = stepSpring(
        { value: s.thumbScale, velocity: s.thumbScaleVel },
        s.targetThumbScale,
        dt,
        { stiffness: 460, damping: 24, precision: 0.004 }
      );
      s.thumbScale = scaleStep.value;
      s.thumbScaleVel = scaleStep.velocity;

      drawFrame();

      if (s.isDragging || !bendStep.settled || !ratioStep.settled || !scaleStep.settled) {
        s.rafId = requestAnimationFrame(tick);
      } else {
        s.rafId = 0;
      }
    };

    s.rafId = requestAnimationFrame(tick);
  }, [drawFrame]);

  // Sync external playback time when not actively dragging
  useEffect(() => {
    const s = stateRef.current;
    s.duration = duration;
    if (totalRef.current) {
      totalRef.current.textContent = formatTime(duration);
    }
    if (!s.isDragging) {
      const nextRatio = duration > 0 ? clamp01(currentTime / duration) : 0;
      s.ratio = nextRatio;
      if (elapsedRef.current) {
        elapsedRef.current.textContent = formatTime(currentTime);
      }
      scheduleLoop();
    }
  }, [currentTime, duration, scheduleLoop]);

  // Observe container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        stateRef.current.width = rect.width;
        drawFrame();
      }
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);

    return () => {
      ro.disconnect();
      if (stateRef.current.rafId !== 0) {
        cancelAnimationFrame(stateRef.current.rafId);
        stateRef.current.rafId = 0;
      }
    };
  }, [drawFrame]);

  const computePointerRatio = (clientX: number, clientY: number) => {
    const el = containerRef.current;
    if (!el) return { ratio: 0, bendY: 0 };
    const rect = el.getBoundingClientRect();
    const padX = 16;
    const trackW = Math.max(10, rect.width - padX * 2);
    const ratio = clamp01((clientX - rect.left - padX) / trackW);
    const midY = rect.top + rect.height * 0.54;
    const bendY = computeSilkBend(clientY - midY, 26);
    return { ratio, bendY };
  };

  const emitSeek = (ratio: number, immediate = false) => {
    const s = stateRef.current;
    if (s.duration <= 0) return;
    const seconds = ratio * s.duration;
    if (bubbleTimeRef.current) {
      bubbleTimeRef.current.textContent = formatTime(seconds);
    }
    if (elapsedRef.current) {
      elapsedRef.current.textContent = formatTime(seconds);
    }

    const now = performance.now();
    if (immediate || now - s.lastSeekSentAt >= 65) {
      s.lastSeekSentAt = now;
      onSeekRef.current(seconds);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || stateRef.current.duration <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const s = stateRef.current;
    const { ratio, bendY } = computePointerRatio(e.clientX, e.clientY);
    s.isDragging = true;
    s.pointerId = e.pointerId;
    s.ratio = ratio;
    s.targetBendY = bendY;
    s.targetThumbScale = 1.42;
    triggerHaptic(5);
    emitSeek(ratio, true);
    scheduleLoop();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = stateRef.current;
    if (!s.isDragging || s.pointerId !== e.pointerId) return;
    const { ratio, bendY } = computePointerRatio(e.clientX, e.clientY);
    s.ratio = ratio;
    s.targetBendY = bendY;
    emitSeek(ratio, false);
    scheduleLoop();
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = stateRef.current;
    if (!s.isDragging || s.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const { ratio } = computePointerRatio(e.clientX, e.clientY);
    s.isDragging = false;
    s.pointerId = -1;
    s.ratio = ratio;
    s.targetBendY = 0; // Spring rebound to horizontal rest!
    s.targetThumbScale = 1;
    triggerHaptic(4);
    emitSeek(ratio, true);
    scheduleLoop();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled || duration <= 0) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      onSeek(Math.min(duration, currentTime + 5));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onSeek(Math.max(0, currentTime - 5));
    }
  };

  return (
    <div className="w-full select-none" dir="ltr">
      <div
        ref={containerRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="شريط التقديم والتأخير الحريري"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(currentTime)}
        aria-valuetext={formatTime(currentTime)}
        data-testid="elastic-silk-scrubber"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onKeyDown={handleKeyDown}
        className={`relative h-[76px] w-full touch-none ${
          disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
        }`}
      >
        {/* Floating Preview Time Bubble (GPU transform/opacity only, 100% opaque surface) */}
        <div
          ref={bubbleRef}
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 z-10 rounded-lg border border-white/12 bg-[#0B0E16] px-2.5 py-1 text-xs font-medium text-[#F5F5F7] will-change-transform"
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        >
          <span ref={bubbleTimeRef} className="font-mono-num tabular-nums">
            {formatTime(currentTime)}
          </span>
        </div>

        <canvas
          ref={canvasRef}
          className="block h-full w-full"
          aria-hidden="true"
        />
      </div>

      {/* Clean unboxed tabular timestamps */}
      <div className="mt-0.5 flex items-center justify-between px-3 text-xs font-medium text-[#F5F5F7]/65 font-mono-num tabular-nums">
        <span ref={elapsedRef}>{formatTime(currentTime)}</span>
        <span ref={totalRef}>{formatTime(duration)}</span>
      </div>
    </div>
  );
}
