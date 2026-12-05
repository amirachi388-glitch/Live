let sharedCtx: AudioContext | null = null;
let unlocked = false;

function ensureAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedCtx) {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      sharedCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedCtx.state === 'suspended') {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

export function unlockTvSound(): void {
  unlocked = true;
  ensureAudioContext();
}

/**
 * Synthesizes subtle tvOS-style navigation feedback purely via Web Audio API
 * (zero external audio files):
 * - 'move': gentle sine sweep 420Hz -> 180Hz over 28ms at 0.04 gain
 * - 'confirm': slightly deeper tactile confirmation tone on OK/Enter
 */
export function playTvUiTone(kind: 'move' | 'confirm', muted = false): void {
  if (muted || !unlocked) return;
  const ctx = ensureAudioContext();
  if (!ctx || ctx.state !== 'running') return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';

    if (kind === 'move') {
      const duration = 0.028;
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(180, now + duration);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.04, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.005);
    } else {
      const duration = 0.045;
      osc.frequency.setValueAtTime(280, now);
      osc.frequency.exponentialRampToValueAtTime(135, now + duration);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.048, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.005);
    }
  } catch {
    // Ignore Web Audio errors on restricted devices
  }
}
