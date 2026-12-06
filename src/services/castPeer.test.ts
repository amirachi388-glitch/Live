import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatIceStatsSummary,
  formatPeerErrorDiagnostic,
  getTvPeerId,
  HEARTBEAT_INTERVAL_MS,
  parseIceCandidateType,
  PEER_CONFIG,
  PHONE_CONNECT_TIMEOUT_MS,
  TV_RECONNECT_INTERVAL_MS,
} from './castPeer';

test('getTvPeerId produces unified darcast-v2-tv-XXXX ID with whitespace trimmed', () => {
  assert.equal(getTvPeerId('4829'), 'darcast-v2-tv-4829');
  assert.equal(getTvPeerId(' 1024 '), 'darcast-v2-tv-1024');
});

test('PEER_CONFIG enforces secure signaling, ICE pool/policy, and Metered STUN + TURN/TURNS list', () => {
  assert.equal(PEER_CONFIG.secure, true);
  assert.equal(PEER_CONFIG.config?.iceCandidatePoolSize, 10);
  assert.equal(PEER_CONFIG.config?.iceTransportPolicy, 'all');

  const iceServers = (PEER_CONFIG.config?.iceServers ?? []) as RTCIceServer[];
  assert.deepEqual(iceServers, [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.relay.metered.ca:80' },
    {
      urls: 'turn:global.relay.metered.ca:80',
      username: '4fd7e8ead013a5bbb1359172',
      credential: '0I5VxHa/vzljYuo2',
    },
    {
      urls: 'turn:global.relay.metered.ca:80?transport=tcp',
      username: '4fd7e8ead013a5bbb1359172',
      credential: '0I5VxHa/vzljYuo2',
    },
    {
      urls: 'turn:global.relay.metered.ca:443',
      username: '4fd7e8ead013a5bbb1359172',
      credential: '0I5VxHa/vzljYuo2',
    },
    {
      urls: 'turns:global.relay.metered.ca:443?transport=tcp',
      username: '4fd7e8ead013a5bbb1359172',
      credential: '0I5VxHa/vzljYuo2',
    },
  ]);
});

test('connection timeout is 25s for TURN 443 traversal alongside reconnect & heartbeat intervals', () => {
  assert.equal(PHONE_CONNECT_TIMEOUT_MS, 25000);
  assert.equal(TV_RECONNECT_INTERVAL_MS, 4000);
  assert.ok(HEARTBEAT_INTERVAL_MS >= 15000 && HEARTBEAT_INTERVAL_MS <= 30000);
});

test('parseIceCandidateType extracts host, srflx, and relay from object type or SDP candidate string', () => {
  assert.equal(parseIceCandidateType({ type: 'host' }), 'host');
  assert.equal(parseIceCandidateType({ type: 'srflx' }), 'srflx');
  assert.equal(parseIceCandidateType({ type: 'relay' }), 'relay');
  assert.equal(
    parseIceCandidateType({
      candidate:
        'candidate:842163049 1 udp 1677729535 203.0.113.10 54321 typ srflx raddr 192.168.1.5 rport 54321',
    }),
    'srflx'
  );
  assert.equal(
    parseIceCandidateType(
      'candidate:1467250027 1 tcp 33562623 198.51.100.2 443 typ relay raddr 203.0.113.10 rport 50123'
    ),
    'relay'
  );
  assert.equal(
    parseIceCandidateType('candidate:1 1 udp 2122260223 192.168.1.5 55110 typ host'),
    'host'
  );
  assert.equal(parseIceCandidateType(null), null);
  assert.equal(parseIceCandidateType(''), null);
});

test('formatPeerErrorDiagnostic appends concise ICE candidate diagnostics on WebRTC/timeout errors', () => {
  assert.equal(
    formatPeerErrorDiagnostic('peer-unavailable', '4829'),
    'الكود 4829 غير نشط على التلفاز (peer-unavailable)'
  );
  assert.match(formatPeerErrorDiagnostic('network'), /\(network\)/);
  assert.match(formatPeerErrorDiagnostic('server-error'), /\(server-error\)/);
  assert.match(formatPeerErrorDiagnostic('disconnected'), /\(disconnected\)/);

  const zeroRelay = { host: 2, srflx: 1, relay: 0 };
  assert.equal(formatIceStatsSummary(zeroRelay), '[host:2 srflx:1 relay:0]');
  assert.equal(
    formatPeerErrorDiagnostic('ice-failed', '4829', zeroRelay),
    'جدار الحماية أو الشبكة منع الربط المباشر (ice-failed [host:2 srflx:1 relay:0])'
  );
  assert.equal(
    formatPeerErrorDiagnostic('timeout', '4829', { host: 1, srflx: 0, relay: 2 }),
    'انتهت مهلة الاتصال — تأكد من ظهور الحالة الخضراء على التلفاز (timeout [host:1 srflx:0 relay:2])'
  );
});
