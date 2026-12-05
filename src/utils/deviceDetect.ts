import { isValidPairingCode } from './media';

export type DetectedMode = 'tv' | 'phone';

export const STORAGE_MANUAL_MODE_KEY = 'darcast_manual_mode';

export const TV_USER_AGENT_REGEX =
  /TV|SmartTV|AndroidTV|GoogleTV|AFT|BRAVIA|Tizen|Web0S|WebOS|TV Bro|BrowseHere|CrKey|Roku|AppleTV|Xbox|PlayStation|MiTV|Shield/i;

const MOBILE_USER_AGENT_REGEX = /Mobi|iPhone|iPad|iPod/i;

export interface DeviceSignals {
  search: string;
  manualMode: string | null;
  userAgent: string;
  maxTouchPoints: number;
  hasOnTouchStart: boolean;
  innerWidth: number;
  innerHeight: number;
}

export interface InitialAppRoute {
  mode: DetectedMode;
  pairCode: string | null;
}

function readBrowserSignals(): DeviceSignals {
  let manualMode: string | null = null;
  try {
    manualMode = localStorage.getItem(STORAGE_MANUAL_MODE_KEY);
  } catch {
    manualMode = null;
  }

  return {
    search: typeof window !== 'undefined' ? window.location.search : '',
    manualMode,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent || '' : '',
    maxTouchPoints: typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0,
    hasOnTouchStart: typeof window !== 'undefined' ? 'ontouchstart' in window : false,
    innerWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
    innerHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
  };
}

/**
 * Multi-signal screen detection engine with strict priority order:
 * 1. URL parameters (?pair=XXXX, ?mode=phone, ?mode=tv)
 * 2. Saved manual override in localStorage (`darcast_manual_mode`)
 * 3. Multi-signal device heuristics (TV User-Agent, touch + landscape viewport, mobile UA)
 * 4. Safe fallback (landscape > 900px => 'tv', else 'phone')
 */
export function detectInitialRoute(signals?: Partial<DeviceSignals>): InitialAppRoute {
  const s: DeviceSignals = {
    ...readBrowserSignals(),
    ...signals,
  };

  // 1. URL Parameters — highest priority
  const params = new URLSearchParams(s.search);
  const pairParam = params.get('pair')?.trim() ?? '';
  if (isValidPairingCode(pairParam)) {
    return { mode: 'phone', pairCode: pairParam };
  }

  const modeParam = params.get('mode')?.trim().toLowerCase();
  if (modeParam === 'phone') {
    return { mode: 'phone', pairCode: null };
  }
  if (modeParam === 'tv') {
    return { mode: 'tv', pairCode: null };
  }

  // 2. Saved manual switch in localStorage
  if (s.manualMode === 'tv' || s.manualMode === 'phone') {
    return { mode: s.manualMode, pairCode: null };
  }

  // 3. Multi-signal heuristic
  if (TV_USER_AGENT_REGEX.test(s.userAgent)) {
    return { mode: 'tv', pairCode: null };
  }

  const hasTouch = s.maxTouchPoints > 0 || s.hasOnTouchStart;
  const isWideLandscape = s.innerWidth >= 820 && s.innerWidth > s.innerHeight;
  const isMobileUA = MOBILE_USER_AGENT_REGEX.test(s.userAgent);

  if ((!hasTouch && isWideLandscape) || (!isMobileUA && !hasTouch)) {
    return { mode: 'tv', pairCode: null };
  }

  if (isMobileUA || (hasTouch && s.innerWidth < 820)) {
    return { mode: 'phone', pairCode: null };
  }

  // 4. Safe fallback
  const fallbackMode: DetectedMode =
    s.innerWidth > 900 && s.innerWidth > s.innerHeight ? 'tv' : 'phone';
  return { mode: fallbackMode, pairCode: null };
}

export function detectInitialMode(signals?: Partial<DeviceSignals>): DetectedMode {
  return detectInitialRoute(signals).mode;
}

export function saveManualMode(mode: DetectedMode): void {
  try {
    localStorage.setItem(STORAGE_MANUAL_MODE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}
