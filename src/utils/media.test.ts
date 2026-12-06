import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPairUrl,
  buildTvPeerId,
  extractYouTubeId,
  formatOffsetLabel,
  formatSpeedLabel,
  formatTime,
  generatePairingCode,
  isValidPairingCode,
  parseDirectMediaUrl,
} from './media';
import { computeSilkBend, snapToNotchIndex, stepSpring } from './physics';

test('pairing code generation and validation enforce 4-digit range 1000-9999', () => {
  assert.equal(generatePairingCode(() => 0), '1000');
  assert.equal(generatePairingCode(() => 0.9999), '9999');
  assert.equal(isValidPairingCode('4829'), true);
  assert.equal(isValidPairingCode('482'), false);
  assert.equal(isValidPairingCode('abcd'), false);
  assert.equal(buildTvPeerId('4829'), 'darcast-v2-tv-4829');
});

test('buildPairUrl and time/speed/offset formatting', () => {
  assert.equal(
    buildPairUrl('https://darcast.app/', '/', '4829'),
    'https://darcast.app/?pair=4829'
  );
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(245), '04:05');
  assert.equal(formatTime(4462), '01:14:22');
  assert.equal(formatSpeedLabel(1), '1x');
  assert.equal(formatSpeedLabel(1.25), '1.25x');
  assert.equal(formatSpeedLabel(1.5), '1.5x');
  assert.equal(formatOffsetLabel(0), '0.0s');
  assert.equal(formatOffsetLabel(0.5), '+0.5s');
  assert.equal(formatOffsetLabel(-1.5), '-1.5s');
});

test('parseDirectMediaUrl validates YouTube, direct MP4, and rejects unsafe schemes', () => {
  assert.equal(extractYouTubeId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(
    extractYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12'),
    'dQw4w9WgXcQ'
  );
  assert.equal(
    extractYouTubeId('https://www.youtube.com/shorts/dQw4w9WgXcQ'),
    'dQw4w9WgXcQ'
  );

  const yt = parseDirectMediaUrl('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(yt.valid, true);
  if (yt.valid) {
    assert.equal(yt.kind, 'youtube');
    assert.equal(yt.youtubeId, 'dQw4w9WgXcQ');
  }

  const mp4 = parseDirectMediaUrl('https://cdn.example.com/movies/desert_night.mp4');
  assert.equal(mp4.valid, true);
  if (mp4.valid) {
    assert.equal(mp4.kind, 'url');
    assert.equal(mp4.title, 'desert_night.mp4');
  }

  const badJs = parseDirectMediaUrl('javascript:alert(1)');
  assert.equal(badJs.valid, false);

  const empty = parseDirectMediaUrl('   ');
  assert.equal(empty.valid, false);
});

test('physics spring converges cleanly and silk bend/notches behave deterministically', () => {
  let state = { value: 24, velocity: 0 };
  let settled = false;
  for (let i = 0; i < 240; i++) {
    const next = stepSpring(state, 0, 1 / 120, { stiffness: 320, damping: 20, precision: 0.05 });
    state = { value: next.value, velocity: next.velocity };
    if (next.settled) {
      settled = true;
      break;
    }
  }
  assert.equal(settled, true);
  assert.equal(state.value, 0);

  assert.equal(computeSilkBend(0, 26), 0);
  assert.ok(computeSilkBend(100, 26) > 20 && computeSilkBend(100, 26) < 26);
  assert.ok(computeSilkBend(-100, 26) < -20 && computeSilkBend(-100, 26) > -26);

  assert.equal(snapToNotchIndex(0, 5), 0);
  assert.equal(snapToNotchIndex(0.24, 5), 1);
  assert.equal(snapToNotchIndex(0.5, 5), 2);
  assert.equal(snapToNotchIndex(1, 5), 4);
});
