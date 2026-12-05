import test from 'node:test';
import assert from 'node:assert/strict';
import { detectInitialMode, detectInitialRoute } from './deviceDetect';

const DESKTOP_BASE = {
  search: '',
  manualMode: null,
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0',
  maxTouchPoints: 0,
  hasOnTouchStart: false,
  innerWidth: 1440,
  innerHeight: 900,
};

test('Priority 1: URL params override manual override and device heuristics', () => {
  assert.deepEqual(
    detectInitialRoute({ ...DESKTOP_BASE, search: '?pair=4829', manualMode: 'tv' }),
    { mode: 'phone', pairCode: '4829' }
  );
  assert.deepEqual(
    detectInitialRoute({ ...DESKTOP_BASE, search: '?mode=phone', manualMode: 'tv' }),
    { mode: 'phone', pairCode: null }
  );
  assert.deepEqual(
    detectInitialRoute({
      ...DESKTOP_BASE,
      search: '?mode=tv',
      manualMode: 'phone',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
      maxTouchPoints: 5,
      innerWidth: 390,
      innerHeight: 844,
    }),
    { mode: 'tv', pairCode: null }
  );
});

test('Priority 2: Saved manual mode overrides heuristics when URL has no override', () => {
  assert.equal(detectInitialMode({ ...DESKTOP_BASE, manualMode: 'phone' }), 'phone');
  assert.equal(
    detectInitialMode({
      ...DESKTOP_BASE,
      manualMode: 'tv',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
      maxTouchPoints: 5,
      innerWidth: 390,
      innerHeight: 844,
    }),
    'tv'
  );
});

test('Priority 3: Multi-signal heuristic detects TV browsers, Android TV, desktops, and mobile phones', () => {
  // TV Bro / Android TV / Smart TV signatures
  assert.equal(
    detectInitialMode({
      ...DESKTOP_BASE,
      userAgent: 'Mozilla/5.0 (Linux; Android 11; SHIELD Android TV) TV Bro/2.0',
      maxTouchPoints: 1,
      innerWidth: 960,
      innerHeight: 540,
    }),
    'tv'
  );

  assert.equal(
    detectInitialMode({
      ...DESKTOP_BASE,
      userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0) AppleWebKit/537.36',
      maxTouchPoints: 0,
      innerWidth: 1920,
      innerHeight: 1080,
    }),
    'tv'
  );

  // Android TV box masquerading as desktop (no touch + wide landscape)
  assert.equal(
    detectInitialMode({
      ...DESKTOP_BASE,
      maxTouchPoints: 0,
      hasOnTouchStart: false,
      innerWidth: 1280,
      innerHeight: 720,
    }),
    'tv'
  );

  // Mobile smartphone (iPhone / Android mobile)
  assert.equal(
    detectInitialMode({
      ...DESKTOP_BASE,
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
      maxTouchPoints: 5,
      hasOnTouchStart: true,
      innerWidth: 412,
      innerHeight: 915,
    }),
    'phone'
  );

  // Touch device narrow viewport
  assert.equal(
    detectInitialMode({
      ...DESKTOP_BASE,
      userAgent: 'Mozilla/5.0 (Linux; Android 14)',
      maxTouchPoints: 5,
      hasOnTouchStart: true,
      innerWidth: 390,
      innerHeight: 844,
    }),
    'phone'
  );
});

test('Priority 4: Safe fallback selects TV for >900px landscape touch tablet-like screens and phone otherwise', () => {
  assert.equal(
    detectInitialMode({
      ...DESKTOP_BASE,
      userAgent: 'Mozilla/5.0 (X11; Linux aarch64)',
      maxTouchPoints: 2,
      hasOnTouchStart: true,
      innerWidth: 1024,
      innerHeight: 600,
    }),
    'tv'
  );

  assert.equal(
    detectInitialMode({
      ...DESKTOP_BASE,
      userAgent: 'Mozilla/5.0 (X11; Linux aarch64)',
      maxTouchPoints: 2,
      hasOnTouchStart: true,
      innerWidth: 850,
      innerHeight: 700,
    }),
    'phone'
  );
});
