import { useRef } from 'react';
import { ChevronUp } from 'lucide-react';
import { formatTime, triggerHaptic } from '../utils/media';

interface AmoledDimmerProps {
  open: boolean;
  currentTime: number;
  duration: number;
  title: string;
  onUnlock: () => void;
}

/**
 * Pure #000000 AMOLED Screen Saver:
 * Saves phone battery during long movies while keeping Wake Lock & WebRTC stream alive.
 * Supports smooth swipe-up gesture (transform only) or tapping the unlock prompt.
 */
export function AmoledDimmer({
  open,
  currentTime,
  duration,
  title,
  onUnlock,
}: AmoledDimmerProps) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const startYRef = useRef<number | null>(null);
  const deltaYRef = useRef<number>(0);

  if (!open) return null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    startYRef.current = e.clientY;
    deltaYRef.current = 0;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (startYRef.current === null || !sheetRef.current) return;
    const dy = e.clientY - startYRef.current;
    if (dy < 0) {
      deltaYRef.current = dy;
      const clamped = Math.max(-180, dy);
      const opacity = Math.max(0.25, 1 + clamped / 240);
      sheetRef.current.style.transition = 'none';
      sheetRef.current.style.transform = `translate3d(0, ${clamped}px, 0)`;
      sheetRef.current.style.opacity = String(opacity);
    }
  };

  const handlePointerEnd = () => {
    if (startYRef.current === null) return;
    const swipedUp = deltaYRef.current <= -75;
    startYRef.current = null;
    deltaYRef.current = 0;

    if (swipedUp) {
      triggerHaptic(8);
      onUnlock();
      return;
    }

    if (sheetRef.current) {
      sheetRef.current.style.transition =
        'transform 260ms cubic-bezier(0.16, 1, 0.3, 1), opacity 220ms ease';
      sheetRef.current.style.transform = 'translate3d(0, 0, 0)';
      sheetRef.current.style.opacity = '1';
    }
  };

  return (
    <div
      ref={sheetRef}
      data-testid="amoled-dimmer"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      className="fixed inset-0 z-50 flex touch-none flex-col items-center justify-between bg-[#000000] px-6 py-12 select-none will-change-transform"
    >
      <div className="text-center">
        <p className="text-xs font-medium text-[#F5F5F7]/25">وضع التعتيم AMOLED · البث مستمر</p>
        {title && (
          <p dir="ltr" className="mt-1.5 max-w-xs truncate text-xs text-[#F5F5F7]/20">
            {title}
          </p>
        )}
      </div>

      {/* Ultra-dim tabular clock */}
      <div dir="ltr" className="text-center font-mono-num tabular-nums">
        <p className="text-4xl font-medium tracking-wider text-[#F5F5F7]/30">
          {formatTime(currentTime)}
        </p>
        {duration > 0 && (
          <p className="mt-1 text-sm text-[#F5F5F7]/18">{formatTime(duration)}</p>
        )}
      </div>

      {/* Swipe-up or tap unlock button */}
      <button
        type="button"
        onClick={() => {
          triggerHaptic(8);
          onUnlock();
        }}
        className="flex min-h-[52px] flex-col items-center justify-center gap-1.5 rounded-2xl px-6 py-3 text-[#F5F5F7]/35 transition-colors hover:text-[#F5F5F7]/65"
      >
        <ChevronUp className="h-5 w-5" aria-hidden="true" />
        <span className="text-sm font-medium">اسحب للأعلى لإعادة الريموت</span>
      </button>
    </div>
  );
}
