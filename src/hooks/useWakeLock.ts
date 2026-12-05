import { useEffect, useRef, useState } from 'react';

export function useWakeLock(active: boolean): { isLocked: boolean } {
  const sentinelRef = useRef<WakeLockSentinel | null>(null);
  const [isLocked, setIsLocked] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const releaseLock = async () => {
      if (sentinelRef.current) {
        try {
          await sentinelRef.current.release();
        } catch {
          // ignore release errors
        }
        sentinelRef.current = null;
      }
      if (!cancelled) {
        setIsLocked(false);
      }
    };

    const requestLock = async () => {
      if (!active || cancelled) return;
      if (!('wakeLock' in navigator) || typeof navigator.wakeLock?.request !== 'function') {
        return;
      }

      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (cancelled) {
          await sentinel.release();
          return;
        }
        sentinelRef.current = sentinel;
        setIsLocked(true);

        sentinel.addEventListener?.('release', () => {
          if (!cancelled) {
            setIsLocked(false);
          }
        });
      } catch {
        if (!cancelled) {
          setIsLocked(false);
        }
      }
    };

    if (active) {
      void requestLock();
    } else {
      void releaseLock();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && active && !cancelled) {
        void requestLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      void releaseLock();
    };
  }, [active]);

  return { isLocked };
}
