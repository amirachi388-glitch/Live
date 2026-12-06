export const TV_PEER_PREFIX = 'darcast-v2-tv-';
export const STORAGE_LAST_TV_KEY = 'darcast_last_tv_code';
export const SESSION_TV_CODE_KEY = 'darcast_tv_session_code';

export const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

export function generatePairingCode(randomFn: () => number = Math.random): string {
  const value = Math.floor(1000 + randomFn() * 9000);
  return String(Math.min(9999, Math.max(1000, value)));
}

export function isValidPairingCode(code: string): boolean {
  return /^\d{4}$/.test(code.trim());
}

export function buildTvPeerId(code: string): string {
  return `${TV_PEER_PREFIX}${code.trim()}`;
}

export function buildPairUrl(origin: string, pathname: string, code: string): string {
  const cleanOrigin = origin.replace(/\/$/, '');
  const cleanPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${cleanOrigin}${cleanPath}?pair=${encodeURIComponent(code)}`;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '00:00';
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export type ParsedDirectMedia =
  | { valid: true; kind: 'youtube'; youtubeId: string; title: string; originalUrl: string }
  | { valid: true; kind: 'url'; url: string; title: string }
  | { valid: false; error: string };

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

export function extractYouTubeId(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
  if (host === 'youtu.be') {
    const id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
    return YOUTUBE_ID_REGEX.test(id) ? id : null;
  }

  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    const v = parsed.searchParams.get('v');
    if (v && YOUTUBE_ID_REGEX.test(v)) return v;

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (
      segments.length >= 2 &&
      (segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live')
    ) {
      return YOUTUBE_ID_REGEX.test(segments[1]) ? segments[1] : null;
    }
  }

  return null;
}

export function parseDirectMediaUrl(input: string): ParsedDirectMedia {
  const trimmed = input.trim();
  if (!trimmed) {
    return { valid: false, error: 'الرجاء إدخال رابط فيديو مباشر أو رابط YouTube.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'صيغة الرابط غير صالحة. تأكد من بدئه بـ https://' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'يُسمح فقط بروابط http أو https الآمنة.' };
  }

  const ytId = extractYouTubeId(trimmed);
  if (ytId) {
    return {
      valid: true,
      kind: 'youtube',
      youtubeId: ytId,
      title: `YouTube (${ytId})`,
      originalUrl: trimmed,
    };
  }

  const filename =
    decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() ?? '') ||
    parsed.hostname;

  return {
    valid: true,
    kind: 'url',
    url: parsed.toString(),
    title: filename,
  };
}

export function formatSpeedLabel(speed: number): string {
  return `${Number.isInteger(speed) ? speed : speed.toFixed(2).replace(/0$/, '')}x`;
}

export function formatOffsetLabel(offsetSec: number): string {
  const rounded = Math.round(offsetSec * 10) / 10;
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(1)}s`;
}

export function triggerHaptic(pattern: number | number[] = 6): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(pattern);
    } catch {
      // Ignore haptic failures on unsupported platforms
    }
  }
}
