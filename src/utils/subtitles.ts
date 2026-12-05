import type { SubtitleCue } from '../types/cast';

/**
 * Decodes subtitle bytes with automatic Arabic encoding detection:
 * 1. UTF-16LE / UTF-16BE / UTF-8 BOM detection
 * 2. Strict UTF-8 validation (`fatal: true`)
 * 3. Automatic Windows-1256 Arabic fallback (prevents garbled mojibake on classic Arabic .srt files)
 */
export function decodeSubtitleBuffer(buffer: ArrayBuffer): {
  text: string;
  encoding: string;
} {
  const bytes = new Uint8Array(buffer);

  // UTF-16 LE BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      text: new TextDecoder('utf-16le').decode(bytes.subarray(2)),
      encoding: 'utf-16le',
    };
  }

  // UTF-16 BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      text: new TextDecoder('utf-16be').decode(bytes.subarray(2)),
      encoding: 'utf-16be',
    };
  }

  // UTF-8 BOM
  const hasUtf8Bom =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const utf8Slice = hasUtf8Bom ? bytes.subarray(3) : bytes;

  try {
    const strictDecoder = new TextDecoder('utf-8', { fatal: true });
    const decoded = strictDecoder.decode(utf8Slice);
    return { text: decoded, encoding: 'utf-8' };
  } catch {
    // Not valid UTF-8 -> decode as Arabic Windows-1256
    try {
      const win1256Decoder = new TextDecoder('windows-1256');
      return { text: win1256Decoder.decode(bytes), encoding: 'windows-1256' };
    } catch {
      // Ultimate safe fallback
      return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8-fallback' };
    }
  }
}

export function parseTimestampToSeconds(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  const match = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/.exec(cleaned);
  if (!match) return null;

  const hours = match[1] !== undefined ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millisStr = (match[4] ?? '0').padEnd(3, '0').slice(0, 3);
  const millis = Number(millisStr);

  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds) ||
    !Number.isFinite(millis)
  ) {
    return null;
  }

  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '') // strip <i>, <b>, <font>, etc.
    .replace(/\{\\[^}]+\}/g, '') // strip ASS/SSA override tags like {\an8}
    .replace(/\r/g, '')
    .trim();
}

export function parseSubtitles(content: string): SubtitleCue[] {
  const normalized = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  let nextId = 1;

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0);

    if (lines.length === 0) continue;

    // Skip WEBVTT header, NOTE, STYLE, REGION blocks
    const firstUpper = lines[0].trim().toUpperCase();
    if (
      firstUpper.startsWith('WEBVTT') ||
      firstUpper.startsWith('NOTE') ||
      firstUpper.startsWith('STYLE') ||
      firstUpper.startsWith('REGION')
    ) {
      continue;
    }

    const timingLineIdx = lines.findIndex((line) => line.includes('-->'));
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx];
    const [startPart, restPart] = timingLine.split('-->');
    if (!startPart || !restPart) continue;

    // Strip optional VTT cue settings after end timestamp (e.g. "align:start position:0%")
    const endToken = restPart.trim().split(/\s+/)[0] ?? '';

    const startSec = parseTimestampToSeconds(startPart);
    const endSec = parseTimestampToSeconds(endToken);

    if (startSec === null || endSec === null || endSec <= startSec) continue;

    const textLines = lines.slice(timingLineIdx + 1);
    const text = cleanCueText(textLines.join('\n'));
    if (!text) continue;

    cues.push({
      id: nextId++,
      startSec,
      endSec,
      text,
    });
  }

  cues.sort((a, b) => a.startSec - b.startSec);
  return cues;
}

/**
 * Finds the active subtitle cue(s) at `currentTimeSec` adjusted by `offsetSec`.
 * Positive `offsetSec` delays subtitles (shows them later), negative advances them.
 */
export function findActiveSubtitleText(
  cues: SubtitleCue[],
  currentTimeSec: number,
  offsetSec = 0
): string | null {
  if (!cues.length || !Number.isFinite(currentTimeSec)) return null;

  const targetTime = currentTimeSec - offsetSec;

  // Binary search for the last cue whose startSec <= targetTime
  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].startSec <= targetTime) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate === -1) return null;

  // Collect overlapping active cues around candidate
  const active: string[] = [];
  for (let i = Math.max(0, candidate - 3); i <= Math.min(cues.length - 1, candidate + 1); i++) {
    const cue = cues[i];
    if (targetTime >= cue.startSec && targetTime <= cue.endSec) {
      active.push(cue.text);
    }
  }

  return active.length > 0 ? active.join('\n') : null;
}
