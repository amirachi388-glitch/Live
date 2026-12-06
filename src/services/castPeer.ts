import Peer, { type DataConnection, type MediaConnection, type PeerOptions } from 'peerjs';
import type { CastMessage, PeerConnectionStatus, TvSignalingStatus } from '../types/cast';
import {
  generatePairingCode,
  SESSION_TV_CODE_KEY,
  STORAGE_LAST_TV_KEY,
} from '../utils/media';

const LOCAL_SIGNAL_CHANNEL = 'darcast-local-webrtc-v2';

/**
 * Single shared Peer ID generator used by both TV (registration) and Phone (connection).
 */
export const getTvPeerId = (code: string): string => `darcast-v2-tv-${code.trim()}`;

/**
 * Single shared PeerJS + WebRTC STUN/TURN configuration used identically by both TV and Phone.
 * Includes UDP, TCP, and port 443 TURN relays so home Wi-Fi routers with client isolation or
 * symmetric NAT can traverse reliably.
 */
export const PEER_CONFIG: PeerOptions = {
  secure: true,
  debug: 1,
  config: {
    iceCandidatePoolSize: 10,
    iceTransportPolicy: 'all',
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:openrelay.metered.ca:80' },
      {
        urls: 'turn:openrelay.metered.ca:80',
        username: 'openrelayproject',
        credential: 'openrelayproject',
      },
      {
        urls: 'turn:openrelay.metered.ca:443',
        username: 'openrelayproject',
        credential: 'openrelayproject',
      },
      {
        urls: 'turn:openrelay.metered.ca:443?transport=tcp',
        username: 'openrelayproject',
        credential: 'openrelayproject',
      },
    ],
  },
};

export const PHONE_CONNECT_TIMEOUT_MS = 25000;
export const TV_RECONNECT_INTERVAL_MS = 4000;
export const HEARTBEAT_INTERVAL_MS = 20000;
export const ICE_RESTART_GRACE_MS = 5500;

export interface IceCandidateStats {
  host: number;
  srflx: number;
  relay: number;
}

export function createEmptyIceStats(): IceCandidateStats {
  return { host: 0, srflx: 0, relay: 0 };
}

/**
 * Extracts ICE candidate type ('host' | 'srflx' | 'relay') from either RTCIceCandidate.type
 * or the raw SDP candidate string (fallback for older Android TV WebView / TV Bro builds).
 */
export function parseIceCandidateType(
  candidate: { type?: string | null; candidate?: string | null } | string | null | undefined
): keyof IceCandidateStats | null {
  if (!candidate) return null;

  if (typeof candidate !== 'string') {
    const directType = candidate.type?.toLowerCase();
    if (directType === 'host' || directType === 'srflx' || directType === 'relay') {
      return directType;
    }
    if (candidate.candidate) {
      return parseIceCandidateType(candidate.candidate);
    }
    return null;
  }

  const match = /\btyp\s+(host|srflx|relay)\b/i.exec(candidate);
  if (!match) return null;
  const kind = match[1].toLowerCase();
  if (kind === 'host' || kind === 'srflx' || kind === 'relay') {
    return kind;
  }
  return null;
}

export function formatIceStatsSummary(stats: IceCandidateStats): string {
  return `[host:${stats.host} srflx:${stats.srflx} relay:${stats.relay}]`;
}

export function formatPeerErrorDiagnostic(
  errorCode: string,
  tvCode?: string,
  iceStats?: IceCandidateStats
): string {
  const normalized = (errorCode || 'unknown').trim().toLowerCase();
  const iceSuffix = iceStats ? ` ${formatIceStatsSummary(iceStats)}` : '';

  switch (normalized) {
    case 'peer-unavailable':
      return tvCode
        ? `الكود ${tvCode} غير نشط على التلفاز (peer-unavailable)`
        : 'الكود غير نشط على التلفاز (peer-unavailable)';
    case 'network':
      return 'تعذّر الوصول لخادم الإشارة (network)';
    case 'server-error':
      return 'خادم الإشارة لا يستجيب حالياً (server-error)';
    case 'socket-error':
      return 'تعذّر فتح اتصال خادم الربط (socket-error)';
    case 'socket-closed':
      return 'أُغلق اتصال خادم الربط (socket-closed)';
    case 'disconnected':
      return 'انقطع الاتصال بخادم الربط (disconnected)';
    case 'ice-failed':
      return `جدار الحماية أو الشبكة منع الربط المباشر (ice-failed${iceSuffix})`;
    case 'timeout':
      return `انتهت مهلة الاتصال — تأكد من ظهور الحالة الخضراء على التلفاز (timeout${iceSuffix})`;
    case 'webrtc':
      return `تعذّر إنشاء قناة WebRTC المباشرة (webrtc${iceSuffix})`;
    default:
      return `تعذّر إتمام الربط (${normalized}${iceSuffix})`;
  }
}

async function mergeStatsFromPeerConnection(
  pc: RTCPeerConnection | undefined,
  eventStats: IceCandidateStats
): Promise<IceCandidateStats> {
  const merged: IceCandidateStats = { ...eventStats };
  if (!pc || typeof pc.getStats !== 'function') {
    return merged;
  }
  try {
    const report = await pc.getStats();
    const counted: IceCandidateStats = createEmptyIceStats();
    report.forEach((stat) => {
      if (stat.type === 'local-candidate') {
        const candidateType = (stat as { candidateType?: string }).candidateType?.toLowerCase();
        if (candidateType === 'host' || candidateType === 'srflx' || candidateType === 'relay') {
          counted[candidateType] += 1;
        }
      }
    });
    merged.host = Math.max(merged.host, counted.host);
    merged.srflx = Math.max(merged.srflx, counted.srflx);
    merged.relay = Math.max(merged.relay, counted.relay);
  } catch {
    // Ignore browser getStats restrictions
  }
  return merged;
}

type LocalSignalPacket =
  | { kind: 'ping'; code: string; from: string }
  | { kind: 'pong'; code: string; from: string }
  | { kind: 'connect_req'; code: string; from: string }
  | { kind: 'connect_ack'; code: string; from: string }
  | { kind: 'msg'; code: string; from: string; payload: CastMessage }
  | { kind: 'offer'; code: string; from: string; sdp: RTCSessionDescriptionInit }
  | { kind: 'answer'; code: string; from: string; sdp: RTCSessionDescriptionInit }
  | { kind: 'ice'; code: string; from: string; candidate: RTCIceCandidateInit }
  | { kind: 'bye'; code: string; from: string };

export interface TvCastHostCallbacks {
  onCodeReady: (code: string) => void;
  onSignalingChange: (
    signaling: TvSignalingStatus,
    message: string,
    errorCode?: string | null
  ) => void;
  onPhoneConnected: () => void;
  onPhoneDisconnected: () => void;
  onRemoteStream: (stream: MediaStream | null) => void;
  onMessage: (msg: CastMessage) => void;
}

export class TvCastHost {
  private peer: Peer | null = null;
  private dataConn: DataConnection | null = null;
  private mediaConn: MediaConnection | null = null;
  private code = '';
  private destroyed = false;
  private isPeerOpen = false;
  private phoneHandshakeDone = false;
  private retryCount = 0;

  private reconnectTimerId: number | null = null;
  private heartbeatTimerId: number | null = null;
  private onlineHandler: (() => void) | null = null;

  // Same-browser local WebRTC bridge (used when testing TV + Phone in two tabs on the same browser)
  private bc: BroadcastChannel | null = null;
  private localPc: RTCPeerConnection | null = null;
  private localDc: RTCDataChannel | null = null;
  private pendingLocalIce: RTCIceCandidateInit[] = [];
  private readonly instanceId = `tv-${Math.random().toString(36).slice(2, 9)}`;

  private readonly callbacks: TvCastHostCallbacks;

  constructor(callbacks: TvCastHostCallbacks) {
    this.callbacks = callbacks;
  }

  public start(forceNewCode = false): void {
    this.cleanupConnections();
    this.destroyed = false;
    this.retryCount = 0;

    let initialCode = '';
    if (!forceNewCode) {
      try {
        const stored = sessionStorage.getItem(SESSION_TV_CODE_KEY);
        if (stored && /^\d{4}$/.test(stored)) {
          initialCode = stored;
        }
      } catch {
        // ignore storage errors
      }
    }

    if (!initialCode) {
      initialCode = generatePairingCode();
    }

    this.attachNetworkListeners();
    this.registerWithCode(initialCode);
  }

  public regenerateCode(): void {
    this.start(true);
  }

  public reconnectNow(): void {
    if (this.destroyed) return;
    this.clearReconnectTimer();

    if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
      this.callbacks.onSignalingChange('connecting', 'جاري الاتصال بخادم الربط...', null);
      try {
        this.peer.reconnect();
        return;
      } catch {
        // fall through to clean re-registration
      }
    }

    // Re-register cleanly with current code
    this.registerWithCode(this.code || generatePairingCode());
  }

  public send(message: CastMessage): void {
    if (this.dataConn && this.dataConn.open) {
      try {
        this.dataConn.send(message);
        return;
      } catch {
        // fall through
      }
    }
    if (this.localDc && this.localDc.readyState === 'open') {
      try {
        this.localDc.send(JSON.stringify(message));
        return;
      } catch {
        // fall through
      }
    }
    if (this.bc && this.code) {
      try {
        this.bc.postMessage({
          kind: 'msg',
          code: this.code,
          from: this.instanceId,
          payload: message,
        });
      } catch {
        // ignore
      }
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.detachNetworkListeners();
    this.cleanupConnections();
  }

  private registerWithCode(code: string): void {
    if (this.destroyed) return;
    this.code = code;
    this.isPeerOpen = false;
    this.clearReconnectTimer();

    try {
      sessionStorage.setItem(SESSION_TV_CODE_KEY, code);
    } catch {
      // ignore
    }

    this.callbacks.onCodeReady(code);
    // Strict honest status: before peer.on('open'), NEVER claim ready!
    this.callbacks.onSignalingChange('connecting', 'جاري الاتصال بخادم الربط...', null);
    this.setupLocalSignalBridge();

    const peerId = getTvPeerId(code);
    try {
      this.peer?.destroy();
    } catch {
      // ignore
    }

    const peer = new Peer(peerId, PEER_CONFIG);
    this.peer = peer;

    peer.on('open', () => {
      if (this.destroyed || this.peer !== peer) return;
      this.isPeerOpen = true;
      this.retryCount = 0;
      this.clearReconnectTimer();
      this.startHeartbeat();

      if (this.phoneHandshakeDone) {
        this.callbacks.onSignalingChange(
          'phone-connected',
          'متصل بجوالك — اختر فيلماً من الجوال لبدء العرض',
          null
        );
      } else {
        this.callbacks.onSignalingChange(
          'ready',
          'متصل بالخادم · جاهز لاستقبال جوالك',
          null
        );
      }
    });

    peer.on('connection', (conn) => {
      if (this.destroyed || this.peer !== peer) return;

      if (this.dataConn && this.dataConn !== conn) {
        try {
          this.dataConn.close();
        } catch {
          // ignore
        }
      }
      this.dataConn = conn;
      this.phoneHandshakeDone = false;

      // Monitor TV-side ICE state: ignore transient 'disconnected' and attempt one restartIce() on 'failed'
      let tvIceMonitorPc: RTCPeerConnection | null = null;
      let tvIceRestartAttempted = false;
      const attachTvIceRecovery = () => {
        const pc = (conn as unknown as { peerConnection?: RTCPeerConnection }).peerConnection;
        if (!pc || pc === tvIceMonitorPc) return;
        tvIceMonitorPc = pc;
        const onIceChange = () => {
          if (this.destroyed || this.dataConn !== conn) return;
          if (pc.iceConnectionState === 'failed' && !tvIceRestartAttempted) {
            tvIceRestartAttempted = true;
            try {
              pc.restartIce?.();
            } catch {
              // ignore unsupported restartIce
            }
          }
        };
        pc.addEventListener('iceconnectionstatechange', onIceChange);
      };
      attachTvIceRecovery();
      window.setTimeout(attachTvIceRecovery, 50);
      window.setTimeout(attachTvIceRecovery, 250);

      const completeHandshake = () => {
        if (this.destroyed || this.dataConn !== conn) return;
        try {
          conn.send({ type: 'ack', role: 'tv' } satisfies CastMessage);
        } catch {
          // ignore
        }
        if (!this.phoneHandshakeDone) {
          this.phoneHandshakeDone = true;
          this.callbacks.onSignalingChange(
            'phone-connected',
            'متصل بجوالك — اختر فيلماً من الجوال لبدء العرض',
            null
          );
          this.callbacks.onPhoneConnected();
        }
      };

      conn.on('data', (raw) => {
        if (this.destroyed || this.dataConn !== conn) return;
        const msg = this.parseCastMessage(raw);
        if (!msg) return;

        if (msg.type === 'hello') {
          completeHandshake();
          return;
        }
        if (msg.type === 'ping') {
          this.send({ type: 'pong', ts: msg.ts });
          return;
        }
        this.callbacks.onMessage(msg);
      });

      conn.on('close', () => {
        if (this.destroyed || this.dataConn !== conn) return;
        this.dataConn = null;
        this.phoneHandshakeDone = false;
        this.callbacks.onRemoteStream(null);
        this.callbacks.onPhoneDisconnected();
        if (this.isPeerOpen) {
          this.callbacks.onSignalingChange(
            'ready',
            'متصل بالخادم · جاهز لاستقبال جوالك',
            null
          );
        }
      });

      conn.on('error', (err) => {
        if (this.destroyed) return;
        const codeStr = (err as { type?: string })?.type || 'webrtc';
        this.callbacks.onSignalingChange(
          'error',
          formatPeerErrorDiagnostic(codeStr),
          codeStr
        );
      });
    });

    peer.on('call', (call) => {
      if (this.destroyed || this.peer !== peer) return;

      if (this.mediaConn && this.mediaConn !== call) {
        try {
          this.mediaConn.close();
        } catch {
          // ignore
        }
      }
      this.mediaConn = call;

      try {
        call.answer();
      } catch {
        // ignore
      }

      call.on('stream', (remoteStream) => {
        if (this.destroyed || this.mediaConn !== call) return;
        this.callbacks.onRemoteStream(remoteStream);
      });

      call.on('close', () => {
        if (this.destroyed || this.mediaConn !== call) return;
        this.mediaConn = null;
        this.callbacks.onRemoteStream(null);
      });

      call.on('error', () => {
        if (this.destroyed || this.mediaConn !== call) return;
        this.callbacks.onRemoteStream(null);
      });
    });

    peer.on('disconnected', () => {
      if (this.destroyed || this.peer !== peer) return;
      this.isPeerOpen = false;
      if (!this.phoneHandshakeDone) {
        this.callbacks.onSignalingChange(
          'error',
          formatPeerErrorDiagnostic('disconnected'),
          'disconnected'
        );
      }
      this.scheduleAutoReconnect();
    });

    peer.on('error', (err: { type?: string }) => {
      if (this.destroyed || this.peer !== peer) return;
      const errType = err?.type || 'network';

      // Auto-regenerate 4-digit code immediately if ID is already occupied (e.g., StrictMode / previous session)
      if (errType === 'unavailable-id' && this.retryCount < 8) {
        this.retryCount += 1;
        const freshCode = generatePairingCode();
        this.registerWithCode(freshCode);
        return;
      }

      this.isPeerOpen = false;
      this.callbacks.onSignalingChange(
        'error',
        formatPeerErrorDiagnostic(errType),
        errType
      );
      this.scheduleAutoReconnect();
    });
  }

  private scheduleAutoReconnect(): void {
    if (this.destroyed || this.reconnectTimerId !== null) return;
    this.reconnectTimerId = window.setInterval(() => {
      if (this.destroyed) {
        this.clearReconnectTimer();
        return;
      }
      const peer = this.peer;
      if (peer && !peer.destroyed) {
        if (peer.disconnected) {
          try {
            peer.reconnect();
            return;
          } catch {
            // fall through to clean register
          }
        } else if (!this.isPeerOpen) {
          this.registerWithCode(this.code || generatePairingCode());
        } else {
          this.clearReconnectTimer();
        }
      } else {
        this.registerWithCode(this.code || generatePairingCode());
      }
    }, TV_RECONNECT_INTERVAL_MS);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimerId !== null) {
      window.clearInterval(this.reconnectTimerId);
      this.reconnectTimerId = null;
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimerId = window.setInterval(() => {
      if (this.destroyed) {
        this.stopHeartbeat();
        return;
      }
      if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
        try {
          this.peer.reconnect();
        } catch {
          // ignore
        }
      }
      if (this.dataConn && this.dataConn.open) {
        try {
          this.dataConn.send({ type: 'ping', ts: Date.now() } satisfies CastMessage);
        } catch {
          // ignore
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimerId !== null) {
      window.clearInterval(this.heartbeatTimerId);
      this.heartbeatTimerId = null;
    }
  }

  private attachNetworkListeners(): void {
    this.detachNetworkListeners();
    if (typeof window === 'undefined') return;
    this.onlineHandler = () => {
      if (!this.destroyed && !this.isPeerOpen) {
        this.reconnectNow();
      }
    };
    window.addEventListener('online', this.onlineHandler);
  }

  private detachNetworkListeners(): void {
    if (typeof window !== 'undefined' && this.onlineHandler) {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }
  }

  private setupLocalSignalBridge(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.bc?.close();
    } catch {
      // ignore
    }
    const bc = new BroadcastChannel(LOCAL_SIGNAL_CHANNEL);
    this.bc = bc;

    bc.onmessage = async (event: MessageEvent<LocalSignalPacket>) => {
      const pkt = event.data;
      if (!pkt || pkt.code !== this.code || pkt.from === this.instanceId) return;

      if (pkt.kind === 'ping') {
        bc.postMessage({ kind: 'pong', code: this.code, from: this.instanceId });
        return;
      }

      if (pkt.kind === 'connect_req') {
        bc.postMessage({ kind: 'connect_ack', code: this.code, from: this.instanceId });
        return;
      }

      if (pkt.kind === 'msg') {
        const msg = pkt.payload;
        if (msg.type === 'hello') {
          this.phoneHandshakeDone = true;
          this.callbacks.onSignalingChange(
            'phone-connected',
            'متصل بجوالك — اختر فيلماً من الجوال لبدء العرض',
            null
          );
          this.callbacks.onPhoneConnected();
          bc.postMessage({
            kind: 'msg',
            code: this.code,
            from: this.instanceId,
            payload: { type: 'ack', role: 'tv' },
          });
          return;
        }
        if (msg.type === 'ping') {
          bc.postMessage({
            kind: 'msg',
            code: this.code,
            from: this.instanceId,
            payload: { type: 'pong', ts: msg.ts },
          });
          return;
        }
        this.callbacks.onMessage(msg);
        return;
      }

      if (pkt.kind === 'offer') {
        try {
          if (!this.localPc) {
            this.createLocalPeerConnection();
          }
          const pc = this.localPc!;
          await pc.setRemoteDescription(new RTCSessionDescription(pkt.sdp));
          for (const candidate of this.pendingLocalIce.splice(0)) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(candidate));
            } catch {
              // ignore stale candidate
            }
          }
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          bc.postMessage({
            kind: 'answer',
            code: this.code,
            from: this.instanceId,
            sdp: pc.localDescription!.toJSON(),
          });
        } catch {
          // ignore
        }
        return;
      }

      if (pkt.kind === 'ice') {
        if (this.localPc && this.localPc.remoteDescription) {
          try {
            await this.localPc.addIceCandidate(new RTCIceCandidate(pkt.candidate));
          } catch {
            // ignore
          }
        } else {
          this.pendingLocalIce.push(pkt.candidate);
        }
        return;
      }

      if (pkt.kind === 'bye') {
        this.closeLocalPeerConnection();
        this.phoneHandshakeDone = false;
        this.callbacks.onRemoteStream(null);
        this.callbacks.onPhoneDisconnected();
        if (this.isPeerOpen) {
          this.callbacks.onSignalingChange(
            'ready',
            'متصل بالخادم · جاهز لاستقبال جوالك',
            null
          );
        }
      }
    };
  }

  private createLocalPeerConnection(): void {
    this.closeLocalPeerConnection();
    const pc = new RTCPeerConnection();
    this.localPc = pc;

    pc.onicecandidate = (e) => {
      if (e.candidate && this.bc) {
        this.bc.postMessage({
          kind: 'ice',
          code: this.code,
          from: this.instanceId,
          candidate: e.candidate.toJSON(),
        });
      }
    };

    pc.ondatachannel = (e) => {
      const dc = e.channel;
      this.localDc = dc;
      dc.onmessage = (msgEvent) => {
        if (this.destroyed) return;
        const msg = this.parseCastMessage(msgEvent.data);
        if (!msg) return;
        if (msg.type === 'hello') {
          this.phoneHandshakeDone = true;
          this.callbacks.onSignalingChange(
            'phone-connected',
            'متصل بجوالك — اختر فيلماً من الجوال لبدء العرض',
            null
          );
          this.callbacks.onPhoneConnected();
          this.send({ type: 'ack', role: 'tv' });
          return;
        }
        this.callbacks.onMessage(msg);
      };
    };

    pc.ontrack = (e) => {
      if (this.destroyed) return;
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      this.callbacks.onRemoteStream(stream);
    };
  }

  private closeLocalPeerConnection(): void {
    try {
      this.localDc?.close();
    } catch {
      // ignore
    }
    this.localDc = null;
    try {
      this.localPc?.close();
    } catch {
      // ignore
    }
    this.localPc = null;
    this.pendingLocalIce = [];
  }

  private parseCastMessage(raw: unknown): CastMessage | null {
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw) as CastMessage;
        return parsed && typeof parsed === 'object' && 'type' in parsed ? parsed : null;
      } catch {
        return null;
      }
    }
    if (raw && typeof raw === 'object' && 'type' in (raw as Record<string, unknown>)) {
      return raw as CastMessage;
    }
    return null;
  }

  private cleanupConnections(): void {
    this.clearReconnectTimer();
    this.stopHeartbeat();
    this.isPeerOpen = false;
    this.phoneHandshakeDone = false;

    try {
      this.mediaConn?.close();
    } catch {
      // ignore
    }
    this.mediaConn = null;

    try {
      this.dataConn?.close();
    } catch {
      // ignore
    }
    this.dataConn = null;

    try {
      this.peer?.destroy();
    } catch {
      // ignore
    }
    this.peer = null;

    this.closeLocalPeerConnection();
    try {
      this.bc?.close();
    } catch {
      // ignore
    }
    this.bc = null;
  }
}

export interface PhoneCastSenderCallbacks {
  onStatusChange: (
    status: PeerConnectionStatus,
    message?: string,
    errorCode?: string | null
  ) => void;
  onConnected: (tvCode: string) => void;
  onDisconnected: (reason?: string) => void;
  onMessage: (msg: CastMessage) => void;
}

export class PhoneCastSender {
  private peer: Peer | null = null;
  private peerOpen = false;
  private dataConn: DataConnection | null = null;
  private mediaConn: MediaConnection | null = null;
  private targetCode = '';
  private destroyed = false;
  private handshakeCompleted = false;
  private connectTimeoutId: number | null = null;
  private iceFailGraceTimerId: number | null = null;
  private connectAttemptSeq = 0;
  private currentIceStats: IceCandidateStats = createEmptyIceStats();

  // Same-browser local WebRTC fallback
  private bc: BroadcastChannel | null = null;
  private localPc: RTCPeerConnection | null = null;
  private localDc: RTCDataChannel | null = null;
  private pendingLocalIce: RTCIceCandidateInit[] = [];
  private useLocalTransport = false;
  private readonly instanceId = `phone-${Math.random().toString(36).slice(2, 9)}`;

  private readonly callbacks: PhoneCastSenderCallbacks;

  constructor(callbacks: PhoneCastSenderCallbacks) {
    this.callbacks = callbacks;
  }

  public connect(code: string): void {
    const attemptSeq = ++this.connectAttemptSeq;
    this.resetActiveConnection();
    this.destroyed = false;
    this.handshakeCompleted = false;
    this.useLocalTransport = false;
    this.targetCode = code.trim();

    this.callbacks.onStatusChange(
      'connecting',
      `جاري الاتصال بالشاشة ${this.targetCode}...`,
      null
    );

    // Probe same-browser TV tab first (for instant local multi-tab testing on same device)
    this.probeLocalTv(this.targetCode).then((foundLocal) => {
      if (this.destroyed || attemptSeq !== this.connectAttemptSeq) return;
      if (foundLocal) {
        void this.connectViaLocalWebRtc(this.targetCode, attemptSeq);
      } else {
        void this.connectViaPeerJs(this.targetCode, attemptSeq);
      }
    });
  }

  public send(message: CastMessage): void {
    if (this.useLocalTransport) {
      if (this.localDc && this.localDc.readyState === 'open') {
        try {
          this.localDc.send(JSON.stringify(message));
          return;
        } catch {
          // fall through to BroadcastChannel
        }
      }
      if (this.bc && this.targetCode) {
        try {
          this.bc.postMessage({
            kind: 'msg',
            code: this.targetCode,
            from: this.instanceId,
            payload: message,
          });
        } catch {
          // ignore
        }
      }
      return;
    }

    if (this.dataConn && this.dataConn.open) {
      try {
        this.dataConn.send(message);
      } catch {
        // ignore
      }
    }
  }

  public async streamMedia(stream: MediaStream): Promise<void> {
    if (this.destroyed) return;

    if (this.useLocalTransport && this.localPc) {
      for (const sender of this.localPc.getSenders()) {
        try {
          this.localPc.removeTrack(sender);
        } catch {
          // ignore
        }
      }
      for (const track of stream.getTracks()) {
        this.localPc.addTrack(track, stream);
      }
      await this.renegotiateLocalOffer();
      return;
    }

    if (!this.peer || this.peer.destroyed) return;
    this.stopMediaStream();

    const tvPeerId = getTvPeerId(this.targetCode);
    const call = this.peer.call(tvPeerId, stream);
    this.mediaConn = call;

    call.on('error', (err) => {
      if (this.destroyed || this.mediaConn !== call) return;
      const errType = (err as { type?: string })?.type || 'webrtc';
      this.callbacks.onStatusChange(
        'error',
        formatPeerErrorDiagnostic(errType, this.targetCode),
        errType
      );
    });

    call.on('close', () => {
      if (this.mediaConn === call) {
        this.mediaConn = null;
      }
    });
  }

  public stopMediaStream(): void {
    if (this.mediaConn) {
      try {
        this.mediaConn.close();
      } catch {
        // ignore
      }
      this.mediaConn = null;
    }

    if (this.useLocalTransport && this.localPc) {
      for (const sender of this.localPc.getSenders()) {
        try {
          this.localPc.removeTrack(sender);
        } catch {
          // ignore
        }
      }
    }
  }

  public disconnect(notify = true): void {
    this.connectAttemptSeq += 1;
    this.resetActiveConnection();

    try {
      this.peer?.destroy();
    } catch {
      // ignore
    }
    this.peer = null;
    this.peerOpen = false;

    if (notify) {
      this.callbacks.onStatusChange('disconnected', 'تم قطع الاتصال بالتلفاز', null);
      this.callbacks.onDisconnected();
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.disconnect(false);
  }

  /**
   * Step 1: Guarantee Phone's Peer instance reaches 'open' BEFORE calling peer.connect().
   */
  private ensurePeerOpen(attemptSeq: number): Promise<Peer> {
    if (this.peer && !this.peer.destroyed && !this.peer.disconnected && this.peerOpen) {
      return Promise.resolve(this.peer);
    }

    try {
      this.peer?.destroy();
    } catch {
      // ignore
    }
    this.peer = null;
    this.peerOpen = false;

    return new Promise<Peer>((resolve, reject) => {
      const peer = new Peer(PEER_CONFIG);
      this.peer = peer;

      let settled = false;

      peer.on('open', () => {
        if (this.destroyed || attemptSeq !== this.connectAttemptSeq || this.peer !== peer) {
          try {
            peer.destroy();
          } catch {
            // ignore
          }
          return;
        }
        this.peerOpen = true;
        if (!settled) {
          settled = true;
          resolve(peer);
        }
      });

      peer.on('error', (err: { type?: string }) => {
        if (this.destroyed || this.peer !== peer) return;
        const errType = err?.type || 'network';
        if (!settled) {
          settled = true;
          reject(errType);
        } else {
          this.failConnection(errType, this.targetCode);
        }
      });

      peer.on('disconnected', () => {
        if (this.destroyed || this.peer !== peer) return;
        this.peerOpen = false;
      });
    });
  }

  private async connectViaPeerJs(code: string, attemptSeq: number): Promise<void> {
    this.clearTimers();
    this.currentIceStats = createEmptyIceStats();

    this.connectTimeoutId = window.setTimeout(() => {
      if (this.destroyed || attemptSeq !== this.connectAttemptSeq || this.handshakeCompleted) return;
      void this.failConnectionWithIceStats('timeout', code);
    }, PHONE_CONNECT_TIMEOUT_MS);

    let peer: Peer;
    try {
      peer = await this.ensurePeerOpen(attemptSeq);
    } catch (errType) {
      if (this.destroyed || attemptSeq !== this.connectAttemptSeq) return;
      this.failConnection(typeof errType === 'string' ? errType : 'network', code);
      return;
    }

    if (this.destroyed || attemptSeq !== this.connectAttemptSeq) return;

    const tvPeerId = getTvPeerId(code);
    // Explicitly use JSON serialization & reliable DataChannel without restrictive extra options
    const conn = peer.connect(tvPeerId, {
      serialization: 'json',
      reliable: true,
    });
    this.dataConn = conn;

    // Track ICE candidate types (host/srflx/relay) & recover from first 'failed' via single restartIce().
    // Never fail prematurely on transient 'disconnected' ICE states.
    let iceMonitorAttachedPc: RTCPeerConnection | null = null;
    let iceRestartAttempted = false;

    const attachIceMonitor = () => {
      const pc = (conn as unknown as { peerConnection?: RTCPeerConnection }).peerConnection;
      if (!pc || pc === iceMonitorAttachedPc) return;
      iceMonitorAttachedPc = pc;

      pc.addEventListener('icecandidate', (event: RTCPeerConnectionIceEvent) => {
        if (this.destroyed || this.dataConn !== conn) return;
        const kind = parseIceCandidateType(event.candidate);
        if (kind) {
          this.currentIceStats[kind] += 1;
        }
      });

      const handleIceStateChange = () => {
        if (this.destroyed || this.dataConn !== conn || this.handshakeCompleted) return;
        const iceState = pc.iceConnectionState;

        // Ignore transient 'disconnected', 'new', 'checking' states — allow TURN/443 time to connect
        if (iceState === 'connected' || iceState === 'completed') {
          this.clearIceGraceTimer();
          return;
        }

        if (iceState === 'failed') {
          if (!iceRestartAttempted) {
            iceRestartAttempted = true;
            try {
              pc.restartIce?.();
            } catch {
              // ignore if browser does not support restartIce
            }

            // If ICE stays stuck in 'failed' after restartIce() grace window, surface real diagnostic
            this.clearIceGraceTimer();
            this.iceFailGraceTimerId = window.setTimeout(() => {
              if (
                this.destroyed ||
                this.dataConn !== conn ||
                attemptSeq !== this.connectAttemptSeq ||
                this.handshakeCompleted
              ) {
                return;
              }
              if (pc.iceConnectionState === 'failed') {
                void this.failConnectionWithIceStats('ice-failed', code);
              }
            }, ICE_RESTART_GRACE_MS);
            return;
          }

          // Second explicit 'failed' transition after restartIce() -> report definitive ice-failed
          this.clearIceGraceTimer();
          void this.failConnectionWithIceStats('ice-failed', code);
        }
      };

      pc.addEventListener('iceconnectionstatechange', handleIceStateChange);
    };

    attachIceMonitor();
    // PeerJS initializes conn.peerConnection asynchronously in some builds; re-check briefly
    window.setTimeout(attachIceMonitor, 50);
    window.setTimeout(attachIceMonitor, 250);

    // On conn.open, immediately send handshake `{ type: 'hello' }` and await TV's `{ type: 'ack' }`
    conn.on('open', () => {
      if (this.destroyed || this.dataConn !== conn || attemptSeq !== this.connectAttemptSeq) return;
      attachIceMonitor();
      this.clearIceGraceTimer();
      try {
        conn.send({ type: 'hello', role: 'phone' } satisfies CastMessage);
      } catch {
        // ignore
      }
    });

    conn.on('data', (raw) => {
      if (this.destroyed || this.dataConn !== conn) return;
      const msg = this.parseCastMessage(raw);
      if (!msg) return;

      if (msg.type === 'ack') {
        this.completeHandshake(code);
        return;
      }
      if (msg.type === 'ping') {
        this.send({ type: 'pong', ts: msg.ts });
        return;
      }

      if (!this.handshakeCompleted && msg.type === 'hello') {
        this.completeHandshake(code);
        return;
      }

      this.callbacks.onMessage(msg);
    });

    conn.on('close', () => {
      if (this.destroyed || this.dataConn !== conn) return;
      this.clearTimers();
      if (this.handshakeCompleted) {
        this.handshakeCompleted = false;
        this.callbacks.onStatusChange('disconnected', 'انقطع الاتصال بشاشة التلفاز.', null);
        this.callbacks.onDisconnected('انقطع الاتصال بشاشة التلفاز.');
      }
    });

    conn.on('error', (err) => {
      if (this.destroyed || this.dataConn !== conn) return;
      const errType = (err as { type?: string })?.type || 'webrtc';
      void this.failConnectionWithIceStats(errType, code);
    });
  }

  private completeHandshake(code: string): void {
    if (this.destroyed || this.handshakeCompleted) return;
    this.handshakeCompleted = true;
    this.clearTimers();
    this.saveLastTvCode(code);
    this.callbacks.onStatusChange('connected', 'متصل بالتلفاز', null);
    this.callbacks.onConnected(code);
  }

  private async failConnectionWithIceStats(errorCode: string, tvCode: string): Promise<void> {
    const pc = (this.dataConn as unknown as { peerConnection?: RTCPeerConnection } | null)
      ?.peerConnection;
    const stats = await mergeStatsFromPeerConnection(pc, this.currentIceStats);
    if (this.destroyed || this.handshakeCompleted) return;
    this.failConnection(errorCode, tvCode, stats);
  }

  private failConnection(
    errorCode: string,
    tvCode: string,
    iceStats?: IceCandidateStats
  ): void {
    this.clearTimers();
    try {
      this.dataConn?.close();
    } catch {
      // ignore
    }
    this.dataConn = null;
    this.handshakeCompleted = false;
    this.callbacks.onStatusChange(
      'error',
      formatPeerErrorDiagnostic(errorCode, tvCode, iceStats),
      iceStats ? `${errorCode} ${formatIceStatsSummary(iceStats)}` : errorCode
    );
  }

  private probeLocalTv(code: string): Promise<boolean> {
    if (typeof BroadcastChannel === 'undefined') {
      return Promise.resolve(false);
    }

    return new Promise((resolve) => {
      const probeChannel = new BroadcastChannel(LOCAL_SIGNAL_CHANNEL);
      let resolved = false;

      const timer = window.setTimeout(() => {
        if (!resolved) {
          resolved = true;
          probeChannel.close();
          resolve(false);
        }
      }, 220);

      probeChannel.onmessage = (event: MessageEvent<LocalSignalPacket>) => {
        if (event.data?.kind === 'pong' && event.data.code === code && !resolved) {
          resolved = true;
          window.clearTimeout(timer);
          probeChannel.close();
          resolve(true);
        }
      };

      probeChannel.postMessage({ kind: 'ping', code, from: this.instanceId });
    });
  }

  private async connectViaLocalWebRtc(code: string, attemptSeq: number): Promise<void> {
    this.useLocalTransport = true;
    const bc = new BroadcastChannel(LOCAL_SIGNAL_CHANNEL);
    this.bc = bc;

    const pc = new RTCPeerConnection();
    this.localPc = pc;

    const dc = pc.createDataChannel('darcast-control', { ordered: true });
    this.localDc = dc;

    dc.onopen = () => {
      if (this.destroyed || attemptSeq !== this.connectAttemptSeq) return;
      this.send({ type: 'hello', role: 'phone' });
    };

    dc.onmessage = (e) => {
      if (this.destroyed) return;
      const msg = this.parseCastMessage(e.data);
      if (!msg) return;
      if (msg.type === 'ack') {
        this.completeHandshake(code);
        return;
      }
      this.callbacks.onMessage(msg);
    };

    pc.onicecandidate = (e) => {
      if (e.candidate && this.bc) {
        this.bc.postMessage({
          kind: 'ice',
          code,
          from: this.instanceId,
          candidate: e.candidate.toJSON(),
        });
      }
    };

    bc.onmessage = async (event: MessageEvent<LocalSignalPacket>) => {
      const pkt = event.data;
      if (!pkt || pkt.code !== code || pkt.from === this.instanceId) return;

      if (pkt.kind === 'connect_ack') {
        // Send exact hello handshake over local channel
        bc.postMessage({
          kind: 'msg',
          code,
          from: this.instanceId,
          payload: { type: 'hello', role: 'phone' },
        });
      } else if (pkt.kind === 'msg') {
        const msg = pkt.payload;
        if (msg.type === 'ack') {
          this.completeHandshake(code);
          return;
        }
        this.callbacks.onMessage(msg);
      } else if (pkt.kind === 'answer' && this.localPc) {
        try {
          await this.localPc.setRemoteDescription(new RTCSessionDescription(pkt.sdp));
          for (const candidate of this.pendingLocalIce.splice(0)) {
            try {
              await this.localPc.addIceCandidate(new RTCIceCandidate(candidate));
            } catch {
              // ignore
            }
          }
        } catch {
          // ignore
        }
      } else if (pkt.kind === 'ice') {
        if (this.localPc && this.localPc.remoteDescription) {
          try {
            await this.localPc.addIceCandidate(new RTCIceCandidate(pkt.candidate));
          } catch {
            // ignore
          }
        } else {
          this.pendingLocalIce.push(pkt.candidate);
        }
      }
    };

    bc.postMessage({ kind: 'connect_req', code, from: this.instanceId });
    await this.renegotiateLocalOffer();
  }

  private async renegotiateLocalOffer(): Promise<void> {
    if (!this.localPc || !this.bc) return;
    try {
      const offer = await this.localPc.createOffer();
      await this.localPc.setLocalDescription(offer);
      this.bc.postMessage({
        kind: 'offer',
        code: this.targetCode,
        from: this.instanceId,
        sdp: this.localPc.localDescription!.toJSON(),
      });
    } catch {
      // ignore
    }
  }

  private resetActiveConnection(): void {
    this.clearTimers();
    this.currentIceStats = createEmptyIceStats();
    if (this.useLocalTransport && this.bc && this.targetCode) {
      try {
        this.bc.postMessage({ kind: 'bye', code: this.targetCode, from: this.instanceId });
      } catch {
        // ignore
      }
    }
    this.stopMediaStream();

    try {
      this.dataConn?.close();
    } catch {
      // ignore
    }
    this.dataConn = null;

    try {
      this.localDc?.close();
    } catch {
      // ignore
    }
    this.localDc = null;

    try {
      this.localPc?.close();
    } catch {
      // ignore
    }
    this.localPc = null;

    try {
      this.bc?.close();
    } catch {
      // ignore
    }
    this.bc = null;
    this.pendingLocalIce = [];
    this.handshakeCompleted = false;
  }

  private saveLastTvCode(code: string): void {
    try {
      localStorage.setItem(STORAGE_LAST_TV_KEY, code);
    } catch {
      // ignore
    }
  }

  private parseCastMessage(raw: unknown): CastMessage | null {
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw) as CastMessage;
        return parsed && typeof parsed === 'object' && 'type' in parsed ? parsed : null;
      } catch {
        return null;
      }
    }
    if (raw && typeof raw === 'object' && 'type' in (raw as Record<string, unknown>)) {
      return raw as CastMessage;
    }
    return null;
  }

  private clearIceGraceTimer(): void {
    if (this.iceFailGraceTimerId !== null) {
      window.clearTimeout(this.iceFailGraceTimerId);
      this.iceFailGraceTimerId = null;
    }
  }

  private clearTimers(): void {
    if (this.connectTimeoutId !== null) {
      window.clearTimeout(this.connectTimeoutId);
      this.connectTimeoutId = null;
    }
    this.clearIceGraceTimer();
  }
}
