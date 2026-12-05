import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  findNearestSpatialCandidate,
  getEdgeBumpVector,
  type SpatialDirection,
} from '../utils/spatialNav';
import { playTvUiTone, unlockTvSound } from '../utils/tvSound';

export interface UseTvNavigationOptions {
  /** Active only in TV mode */
  enabled: boolean;
  /** Container ref defining the active layer / Focus Trap scope */
  scopeRef: RefObject<HTMLElement | null>;
  /** Changes whenever active UI layer switches (triggers auto-focus & focus restoration) */
  scopeKey: string;
  /** True when focusable buttons are active (Waiting screen, OSD open, Modal open, OK prompt). False in pure zero-chrome movie playback. */
  spatialActive: boolean;
  /** Mute synthesized navigation tones during silent movie playback */
  soundMuted: boolean;
  /** Called on any TV remote activity (used to reset OSD 4s inactivity timer) */
  onActivity?: () => void;
  /** Pure playback shortcuts when spatialActive === false */
  onPureOk?: () => void;
  onPureArrowLeft?: () => void;
  onPureArrowRight?: () => void;
  onPureArrowUpDown?: () => void;
  /** Media remote hardware keys */
  onMediaPlayPause?: () => void;
  onMediaFastForward?: () => void;
  onMediaRewind?: () => void;
  /** Back / Escape / Backspace */
  onBack?: () => void;
}

function isElementVisible(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0;
}

function getFocusableElements(scope: HTMLElement | null): HTMLElement[] {
  if (!scope) return [];
  const nodes = Array.from(scope.querySelectorAll<HTMLElement>('[data-tv-focusable="true"]'));
  return nodes.filter(isElementVisible);
}

/**
 * Spatial TV Remote Navigation Engine (tvOS 120fps):
 * - RTL-safe visual geometry search (ArrowRight always moves +X, ArrowLeft always moves -X)
 * - Automatic Focus Trap scoped to active container (`scopeRef`)
 * - Saves & restores previous focused element across modal/layer transitions
 * - Smooth 4px / 140ms edge bump feedback when reaching list edges
 * - Automatic focus on `[data-tv-autofocus="true"]`
 * - Synthesized subtle Web Audio API tones
 */
export function useTvNavigation({
  enabled,
  scopeRef,
  scopeKey,
  spatialActive,
  soundMuted,
  onActivity,
  onPureOk,
  onPureArrowLeft,
  onPureArrowRight,
  onPureArrowUpDown,
  onMediaPlayPause,
  onMediaFastForward,
  onMediaRewind,
  onBack,
}: UseTvNavigationOptions): {
  focusedElement: HTMLElement | null;
  focusElement: (el: HTMLElement | null, playTone?: boolean) => void;
  ringVersion: number;
} {
  const [focusedElement, setFocusedElement] = useState<HTMLElement | null>(null);
  const [ringVersion, setRingVersion] = useState(0);

  const focusedRef = useRef<HTMLElement | null>(null);
  const previousFocusStackRef = useRef<Map<string, HTMLElement>>(new Map());
  const prevScopeKeyRef = useRef<string>(scopeKey);
  const bumpTimeoutRef = useRef<number | null>(null);

  const callbacksRef = useRef({
    onActivity,
    onPureOk,
    onPureArrowLeft,
    onPureArrowRight,
    onPureArrowUpDown,
    onMediaPlayPause,
    onMediaFastForward,
    onMediaRewind,
    onBack,
    soundMuted,
    spatialActive,
  });
  callbacksRef.current = {
    onActivity,
    onPureOk,
    onPureArrowLeft,
    onPureArrowRight,
    onPureArrowUpDown,
    onMediaPlayPause,
    onMediaFastForward,
    onMediaRewind,
    onBack,
    soundMuted,
    spatialActive,
  };

  const applyFocusMarker = useCallback((nextEl: HTMLElement | null) => {
    const prevEl = focusedRef.current;
    if (prevEl && prevEl !== nextEl) {
      prevEl.removeAttribute('data-tv-focused');
    }
    focusedRef.current = nextEl;
    if (nextEl) {
      nextEl.setAttribute('data-tv-focused', 'true');
      try {
        nextEl.focus({ preventScroll: true });
      } catch {
        // ignore focus errors
      }
    }
    setFocusedElement(nextEl);
    setRingVersion((v) => v + 1);
  }, []);

  const focusElement = useCallback(
    (el: HTMLElement | null, playTone = false) => {
      if (el && el !== focusedRef.current && playTone) {
        playTvUiTone('move', callbacksRef.current.soundMuted);
      }
      applyFocusMarker(el);
    },
    [applyFocusMarker]
  );

  const triggerEdgeBump = useCallback((el: HTMLElement, direction: SpatialDirection) => {
    const vec = getEdgeBumpVector(direction);
    if (bumpTimeoutRef.current !== null) {
      window.clearTimeout(bumpTimeoutRef.current);
    }

    el.style.transition = 'transform 70ms cubic-bezier(0.22, 1, 0.36, 1)';
    el.style.transform = `translate3d(${vec.x}px, ${vec.y}px, 0) scale(1.05)`;

    bumpTimeoutRef.current = window.setTimeout(() => {
      el.style.transition = 'transform 140ms cubic-bezier(0.22, 1, 0.36, 1)';
      el.style.transform = '';
      window.setTimeout(() => {
        el.style.transition = '';
      }, 150);
    }, 70);
  }, []);

  // Manage layer transitions: save previous focus, auto-focus `[data-tv-autofocus="true"]` or restore
  useEffect(() => {
    if (!enabled) {
      applyFocusMarker(null);
      return;
    }

    const prevKey = prevScopeKeyRef.current;
    if (prevKey !== scopeKey && focusedRef.current) {
      previousFocusStackRef.current.set(prevKey, focusedRef.current);
    }
    prevScopeKeyRef.current = scopeKey;

    if (!spatialActive) {
      applyFocusMarker(null);
      return;
    }

    const focusInitial = () => {
      const scope = scopeRef.current;
      const focusables = getFocusableElements(scope);
      if (focusables.length === 0) {
        applyFocusMarker(null);
        return;
      }

      const saved = previousFocusStackRef.current.get(scopeKey);
      const autoEl =
        scope?.querySelector<HTMLElement>('[data-tv-focusable="true"][data-tv-autofocus="true"]') ??
        null;

      // Prefer explicit autofocus when entering modals/OSD/prompts, else restored element, else first focusable
      const target =
        (autoEl && isElementVisible(autoEl) ? autoEl : null) ??
        (saved && focusables.includes(saved) ? saved : null) ??
        focusables[0];

      applyFocusMarker(target);
    };

    // React has already committed DOM and assigned scopeRef.current -> focus with zero-frame latency
    focusInitial();
    const rafId = requestAnimationFrame(() => {
      if (!focusedRef.current || !scopeRef.current?.contains(focusedRef.current)) {
        focusInitial();
      } else {
        setRingVersion((v) => v + 1);
      }
    });

    return () => cancelAnimationFrame(rafId);
  }, [enabled, scopeKey, spatialActive, scopeRef, applyFocusMarker]);

  // Pointer hover / click sync so mouse & Android TV air-mouse stay aligned with TvFocusRing
  useEffect(() => {
    if (!enabled || !spatialActive) return;
    const scope = scopeRef.current;
    if (!scope) return;

    const handlePointerMove = (e: PointerEvent) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-tv-focusable="true"]'
      );
      if (target && scope.contains(target) && target !== focusedRef.current && isElementVisible(target)) {
        applyFocusMarker(target);
      }
    };

    const handlePointerDown = () => {
      unlockTvSound();
      callbacksRef.current.onActivity?.();
    };

    scope.addEventListener('pointerover', handlePointerMove);
    window.addEventListener('pointerdown', handlePointerDown);
    return () => {
      scope.removeEventListener('pointerover', handlePointerMove);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [enabled, spatialActive, scopeRef, applyFocusMarker]);

  // Keyboard / Android TV D-Pad listener
  useEffect(() => {
    if (!enabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      unlockTvSound();
      const cb = callbacksRef.current;
      cb.onActivity?.();

      const key = e.key;

      // Hardware Media keys (work in any playback state)
      if (key === 'MediaPlayPause') {
        e.preventDefault();
        cb.onMediaPlayPause?.();
        return;
      }
      if (key === 'MediaFastForward') {
        e.preventDefault();
        cb.onMediaFastForward?.();
        return;
      }
      if (key === 'MediaRewind') {
        e.preventDefault();
        cb.onMediaRewind?.();
        return;
      }

      // Back / Escape / Backspace
      if (key === 'Escape' || key === 'Backspace' || key === 'BrowserBack') {
        e.preventDefault();
        cb.onBack?.();
        return;
      }

      const isArrow =
        key === 'ArrowUp' ||
        key === 'ArrowDown' ||
        key === 'ArrowLeft' ||
        key === 'ArrowRight';

      // Pure Zero-Chrome Cinema Playback Shortcuts (when OSD & modals are closed)
      if (!cb.spatialActive) {
        if (key === 'Enter' || key === ' ') {
          e.preventDefault();
          cb.onPureOk?.();
          return;
        }
        if (key === 'ArrowRight') {
          e.preventDefault();
          cb.onPureArrowRight?.();
          return;
        }
        if (key === 'ArrowLeft') {
          e.preventDefault();
          cb.onPureArrowLeft?.();
          return;
        }
        if (key === 'ArrowUp' || key === 'ArrowDown') {
          e.preventDefault();
          cb.onPureArrowUpDown?.();
          return;
        }
        return;
      }

      // Spatial D-Pad Navigation inside active scope (Focus Trap)
      if (isArrow) {
        e.preventDefault();
        const focusables = getFocusableElements(scopeRef.current);
        if (focusables.length === 0) return;

        let current = focusedRef.current;
        if (!current || !focusables.includes(current)) {
          focusElement(focusables[0], true);
          return;
        }

        const currentRect = current.getBoundingClientRect();
        const others = focusables
          .filter((el) => el !== current)
          .map((el) => {
            const r = el.getBoundingClientRect();
            return {
              item: el,
              rect: { left: r.left, top: r.top, width: r.width, height: r.height },
            };
          });

        const next = findNearestSpatialCandidate(
          {
            left: currentRect.left,
            top: currentRect.top,
            width: currentRect.width,
            height: currentRect.height,
          },
          others,
          key as SpatialDirection
        );

        if (next) {
          focusElement(next, true);
        } else {
          triggerEdgeBump(current, key as SpatialDirection);
        }
        return;
      }

      // OK / Enter / Space activates the currently focused TV control
      if (key === 'Enter' || key === ' ') {
        const current = focusedRef.current;
        if (current && isElementVisible(current)) {
          e.preventDefault();
          playTvUiTone('confirm', cb.soundMuted);
          current.click();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (bumpTimeoutRef.current !== null) {
        window.clearTimeout(bumpTimeoutRef.current);
      }
    };
  }, [enabled, scopeRef, focusElement, triggerEdgeBump]);

  return { focusedElement, focusElement, ringVersion };
}
