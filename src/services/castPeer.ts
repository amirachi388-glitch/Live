import Peer, { type DataConnection, type MediaConnection } from 'peerjs';
import type { CastMessage, PeerConnectionStatus } from '../types/cast';
import {
  buildTvPeerId,
  generatePairingCode,
  SESSION_TV_CODE_KEY,
  STORAGE_LAST_TV_KEY,
} from '../utils/media';

const LOCAL_SIGNAL_CHANNEL = 'darcast-local-webrtc-v1';

const PEER_CONFIG = {
  debug: 0,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ],
  },
};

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
  onStatusChange: (status: PeerConnectionStatus, message?: string) => void;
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
  private retryCount = 0;

  // Same-browser local WebRTC fallback (allows zero-server testing across two tabs)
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

    this.registerWithCode(initialCode);
  }

  public regenerateCode(): void {
    this.start(true);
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
        // ignore send errors
      }
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.cleanupConnections();
  }

  private registerWithCode(code: string): void {
    if (this.destroyed) return;
    this.code = code;

    try {
      sessionStorage.setItem(SESSION_TV_CODE_KEY, code);
    } catch {
      // ignore
    }

    this.callbacks.onCodeReady(code);
    this.callbacks.onStatusChange('waiting', 'في انتظار الاتصال من جوالك على نفس شبكة Wi-Fi...');
    this.setupLocalSignalBridge();

    const peerId = buildTvPeerId(code);
    try {
      this.peer?.destroy();
    } catch {
      // ignore
    }

    const peer = new Peer(peerId, PEER_CONFIG);
    this.peer = peer;

    peer.on('open', () => {
      if (this.destroyed || this.peer !== peer) return;
      this.callbacks.onStatusChange(
        'waiting',
        'في انتظار الاتصال من جوالك على نفس شبكة Wi-Fi...'
      );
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

      conn.on('open', () => {
        if (this.destroyed) return;
        this.callbacks.onStatusChange('connected', 'متصل بجوالك');
        this.callbacks.onPhoneConnected();
        this.send({ type: 'hello', role: 'tv' });
      });

      conn.on('data', (raw) => {
        if (this.destroyed) return;
        const msg = this.parseCastMessage(raw);
        if (msg) {
          this.callbacks.onMessage(msg);
        }
      });

      conn.on('close', () => {
        if (this.destroyed || this.dataConn !== conn) return;
        this.dataConn = null;
        this.callbacks.onRemoteStream(null);
        this.callbacks.onPhoneDisconnected();
        this.callbacks.onStatusChange(
          'waiting',
          'انقطع الاتصال مع الجوال — جاهز للربط مجدداً'
        );
      });

      conn.on('error', () => {
        if (this.destroyed) return;
        this.callbacks.onStatusChange('reconnecting', 'تعثر الاتصال اللحظي مع الجوال...');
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
      // Keep existing P2P stream alive, quietly try reconnecting signaling
      try {
        if (!peer.destroyed) {
          peer.reconnect();
        }
      } catch {
        // ignore
      }
    });

    peer.on('error', (err: { type?: string }) => {
      if (this.destroyed || this.peer !== peer) return;

      if (err?.type === 'unavailable-id' && this.retryCount < 6) {
        this.retryCount += 1;
        const freshCode = generatePairingCode();
        this.registerWithCode(freshCode);
        return;
      }

      if (err?.type === 'network' || err?.type === 'server-error' || err?.type === 'socket-error') {
        // Stay ready (local same-browser bridge still works and user sees calm note)
        this.callbacks.onStatusChange(
          'waiting',
          'في انتظار الاتصال من جوالك على نفس شبكة Wi-Fi...'
        );
      }
    });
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
        this.callbacks.onStatusChange('connected', 'متصل بجوالك');
        this.callbacks.onPhoneConnected();
        bc.postMessage({ kind: 'connect_ack', code: this.code, from: this.instanceId });
        return;
      }

      if (pkt.kind === 'msg') {
        this.callbacks.onMessage(pkt.payload);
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
          // ignore local negotiation errors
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
        this.callbacks.onRemoteStream(null);
        this.callbacks.onPhoneDisconnected();
        this.callbacks.onStatusChange(
          'waiting',
          'انقطع الاتصال مع الجوال — جاهز للربط مجدداً'
        );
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
      dc.onopen = () => {
        if (this.destroyed) return;
        this.callbacks.onStatusChange('connected', 'متصل بجوالك');
        this.callbacks.onPhoneConnected();
        this.send({ type: 'hello', role: 'tv' });
      };
      dc.onmessage = (msgEvent) => {
        if (this.destroyed) return;
        const msg = this.parseCastMessage(msgEvent.data);
        if (msg) this.callbacks.onMessage(msg);
      };
      dc.onclose = () => {
        if (this.destroyed) return;
        this.callbacks.onRemoteStream(null);
        this.callbacks.onPhoneDisconnected();
        this.callbacks.onStatusChange('waiting', 'في انتظار الاتصال من جوالك على نفس شبكة Wi-Fi...');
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
  onStatusChange: (status: PeerConnectionStatus, message?: string) => void;
  onConnected: (tvCode: string) => void;
  onDisconnected: (reason?: string) => void;
  onMessage: (msg: CastMessage) => void;
}

export class PhoneCastSender {
  private peer: Peer | null = null;
  private dataConn: DataConnection | null = null;
  private mediaConn: MediaConnection | null = null;
  private targetCode = '';
  private destroyed = false;
  private connectTimeoutId: number | null = null;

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
    this.disconnect(false);
    this.destroyed = false;
    this.useLocalTransport = false;
    this.targetCode = code.trim();

    this.callbacks.onStatusChange('connecting', `جارٍ الاتصال بالشاشة ${this.targetCode}...`);

    // Probe same-browser TV tab first (instant zero-latency local test if open in another tab)
    this.probeLocalTv(this.targetCode).then((foundLocal) => {
      if (this.destroyed) return;
      if (foundLocal) {
        this.connectViaLocalWebRtc(this.targetCode);
      } else {
        this.connectViaPeerJs(this.targetCode);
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
      // Remove previous tracks
      const senders = this.localPc.getSenders();
      for (const sender of senders) {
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

    const tvPeerId = buildTvPeerId(this.targetCode);
    const call = this.peer.call(tvPeerId, stream);
    this.mediaConn = call;

    call.on('error', () => {
      if (this.destroyed || this.mediaConn !== call) return;
      this.callbacks.onStatusChange(
        'error',
        'تعذر إرسال بث الفيديو عبر الشبكة. تأكد أن الجهازين على نفس شبكة Wi-Fi.'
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
    this.clearTimeout();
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
      this.peer?.destroy();
    } catch {
      // ignore
    }
    this.peer = null;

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

    if (notify) {
      this.callbacks.onStatusChange('disconnected', 'تم قطع الاتصال بالتلفاز');
      this.callbacks.onDisconnected();
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.disconnect(false);
  }

  private connectViaPeerJs(code: string): void {
    const peer = new Peer(PEER_CONFIG);
    this.peer = peer;

    this.connectTimeoutId = window.setTimeout(() => {
      if (this.destroyed || this.peer !== peer) return;
      if (!this.dataConn?.open) {
        this.callbacks.onStatusChange(
          'error',
          'انتهت مهلة الاتصال. تأكد من فتح «بثّ الدار» على شاشة التلفاز وصحة الكود.'
        );
      }
    }, 12000);

    peer.on('open', () => {
      if (this.destroyed || this.peer !== peer) return;
      const tvPeerId = buildTvPeerId(code);
      const conn = peer.connect(tvPeerId, { reliable: true });
      this.dataConn = conn;

      conn.on('open', () => {
        if (this.destroyed || this.dataConn !== conn) return;
        this.clearTimeout();
        this.saveLastTvCode(code);
        this.callbacks.onStatusChange('connected', 'متصل بالتلفاز');
        this.callbacks.onConnected(code);
        this.send({ type: 'hello', role: 'phone' });
      });

      conn.on('data', (raw) => {
        if (this.destroyed) return;
        const msg = this.parseCastMessage(raw);
        if (msg) this.callbacks.onMessage(msg);
      });

      conn.on('close', () => {
        if (this.destroyed || this.dataConn !== conn) return;
        this.clearTimeout();
        this.callbacks.onStatusChange('disconnected', 'انقطع الاتصال بشاشة التلفاز.');
        this.callbacks.onDisconnected('انقطع الاتصال بشاشة التلفاز.');
      });

      conn.on('error', () => {
        if (this.destroyed) return;
        this.clearTimeout();
        this.callbacks.onStatusChange(
          'error',
          'تعذر التواصل مع التلفاز. تحقق من اتصال شبكة Wi-Fi.'
        );
      });
    });

    peer.on('error', (err: { type?: string }) => {
      if (this.destroyed || this.peer !== peer) return;
      this.clearTimeout();

      if (err?.type === 'peer-unavailable') {
        this.callbacks.onStatusChange(
          'error',
          `لم يُعثر على تلفاز بالكود ${code}. تأكد أن الكود ظاهر على شاشة التلفاز.`
        );
        return;
      }

      this.callbacks.onStatusChange(
        'error',
        'تعذر الوصول لخادم التعارف. تأكد من اتصال الجوال بالإنترنت والواي فاي.'
      );
    });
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

  private async connectViaLocalWebRtc(code: string): Promise<void> {
    this.useLocalTransport = true;
    const bc = new BroadcastChannel(LOCAL_SIGNAL_CHANNEL);
    this.bc = bc;
    let connectedNotified = false;

    const markConnected = () => {
      if (this.destroyed || connectedNotified) return;
      connectedNotified = true;
      this.clearTimeout();
      this.saveLastTvCode(code);
      this.callbacks.onStatusChange('connected', 'متصل بالتلفاز');
      this.callbacks.onConnected(code);
      this.send({ type: 'hello', role: 'phone' });
    };

    const pc = new RTCPeerConnection();
    this.localPc = pc;

    const dc = pc.createDataChannel('darcast-control', { ordered: true });
    this.localDc = dc;

    dc.onopen = () => {
      markConnected();
    };

    dc.onmessage = (e) => {
      if (this.destroyed) return;
      const msg = this.parseCastMessage(e.data);
      if (msg) this.callbacks.onMessage(msg);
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
        markConnected();
      } else if (pkt.kind === 'msg') {
        this.callbacks.onMessage(pkt.payload);
      } else if (pkt.kind === 'answer' && this.localPc) {
        try {
          await this.localPc.setRemoteDescription(new RTCSessionDescription(pkt.sdp));
          for (const candidate of this.pendingLocalIce.splice(0)) {
            try {
              await this.localPc.addIceCandidate(new RTCIceCandidate(candidate));
            } catch {
              // ignore stale candidate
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

  private clearTimeout(): void {
    if (this.connectTimeoutId !== null) {
      window.clearTimeout(this.connectTimeoutId);
      this.connectTimeoutId = null;
    }
  }
}
