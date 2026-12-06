import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPeerErrorDiagnostic,
  getTvPeerId,
  HEARTBEAT_INTERVAL_MS,
  PEER_OPTIONS,
  PHONE_CONNECT_TIMEOUT_MS,
  TV_RECONNECT_INTERVAL_MS,
} from './castPeer';

test('getTvPeerId produces unified darcast-v2-tv-XXXX ID with whitespace trimmed', () => {
  assert.equal(getTvPeerId('4829'), 'darcast-v2-tv-4829');
  assert.equal(getTvPeerId(' 1024 '), 'darcast-v2-tv-1024');
});

test('PEER_OPTIONS enforces secure signaling, debug level 1, and 4 explicit STUN servers', () => {
  assert.equal(PEER_OPTIONS.secure, true);
  assert.equal(PEER_OPTIONS.debug, 1);

  const iceServers = (PEER_OPTIONS.config?.iceServers ?? []) as RTCIceServer[];
  const urls = iceServers.map((s: RTCIceServer) => s.urls);
  assert.deepEqual(urls, [
    'stun:stun.l.google.com:19302',
    'stun:stun1.l.google.com:19302',
    'stun:stun2.l.google.com:19302',
    'stun:stun.cloudflare.com:3478',
  ]);
});

test('connection timeout, reconnect cadence, and heartbeat intervals match reliability spec', () => {
  assert.equal(PHONE_CONNECT_TIMEOUT_MS, 18000);
  assert.equal(TV_RECONNECT_INTERVAL_MS, 4000);
  assert.ok(HEARTBEAT_INTERVAL_MS >= 15000 && HEARTBEAT_INTERVAL_MS <= 30000);
});

test('formatPeerErrorDiagnostic returns concise Arabic guidance with real diagnostic code', () => {
  assert.equal(
    formatPeerErrorDiagnostic('peer-unavailable', '4829'),
    'الكود 4829 غير نشط على التلفاز (peer-unavailable)'
  );
  assert.match(formatPeerErrorDiagnostic('network'), /\(network\)/);
  assert.match(formatPeerErrorDiagnostic('server-error'), /\(server-error\)/);
  assert.match(formatPeerErrorDiagnostic('socket-error'), /\(socket-error\)/);
  assert.match(formatPeerErrorDiagnostic('disconnected'), /\(disconnected\)/);
  assert.match(formatPeerErrorDiagnostic('ice-failed'), /\(ice-failed\)/);
  assert.match(formatPeerErrorDiagnostic('timeout'), /\(timeout\)/);
});
