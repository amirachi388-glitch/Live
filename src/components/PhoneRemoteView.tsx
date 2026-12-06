import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Captions,
  Delete,
  Film,
  Headphones,
  Link2,
  Moon,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Tv,
  Unplug,
  Upload,
} from 'lucide-react';
import { PhoneCastSender } from '../services/castPeer';
import {
  createSilentCaptureSession,
  type SilentCaptureResult,
} from '../services/silentCapture';
import { useWakeLock } from '../hooks/useWakeLock';
import type {
  CastMessage,
  MediaSourceType,
  OsdEvent,
  PeerConnectionStatus,
  SubtitleCue,
  SubtitleSettings,
} from '../types/cast';
import {
  formatSpeedLabel,
  isValidPairingCode,
  parseDirectMediaUrl,
  PLAYBACK_SPEEDS,
  STORAGE_LAST_TV_KEY,
  triggerHaptic,
} from '../utils/media';
import { AmoledDimmer } from './AmoledDimmer';
import { ElasticSilkScrubber } from './ElasticSilkScrubber';
import { NotchSlider } from './NotchSlider';
import { PWAInstallButton } from './PWAInstallButton';
import { SpringButton } from './SpringButton';
import { SubtitleDrawer } from './SubtitleDrawer';

interface PhoneRemoteViewProps {
  initialPairCode: string | null;
  onSwitchToTv: () => void;
}

const DEFAULT_SUBTITLE_SETTINGS: SubtitleSettings = {
  enabled: true,
  offsetSec: 0,
  fontSize: 'md',
  filename: '',
};

const SPEED_LABELS = PLAYBACK_SPEEDS.map((s) => formatSpeedLabel(s));

const KEYPAD_ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
];

export function PhoneRemoteView({ initialPairCode, onSwitchToTv }: PhoneRemoteViewProps) {
  const senderRef = useRef<PhoneCastSender | null>(null);
  const captureRef = useRef<SilentCaptureResult | null>(null);
  const hiddenVideoHostRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const manualDisconnectedRef = useRef(false);

  const [codeInput, setCodeInput] = useState<string>(initialPairCode ?? '');
  const [lastTvCode, setLastTvCode] = useState<string | null>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_LAST_TV_KEY);
      return saved && isValidPairingCode(saved) ? saved : null;
    } catch {
      return null;
    }
  });

  const [status, setStatus] = useState<PeerConnectionStatus>('idle');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [connectedCode, setConnectedCode] = useState<string | null>(null);

  // Media Picker & Playback State
  const [pickerTab, setPickerTab] = useState<'local' | 'url'>('local');
  const [showSourcePicker, setShowSourcePicker] = useState(true);
  const [directUrlInput, setDirectUrlInput] = useState('');
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isPreparingFile, setIsPreparingFile] = useState(false);

  const [sourceType, setSourceType] = useState<MediaSourceType>('none');
  const [title, setTitle] = useState('');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [speedIndex, setSpeedIndex] = useState(1); // 1x
  const [privateListening, setPrivateListening] = useState(false);

  // Subtitles & AMOLED Dimmer
  const [subtitleDrawerOpen, setSubtitleDrawerOpen] = useState(false);
  const [subtitles, setSubtitles] = useState<SubtitleCue[]>([]);
  const [subSettings, setSubSettings] = useState<SubtitleSettings>(DEFAULT_SUBTITLE_SETTINGS);
  const [detectedEncoding, setDetectedEncoding] = useState<string | null>(null);
  const [dimmerOpen, setDimmerOpen] = useState(false);

  const playbackRate = PLAYBACK_SPEEDS[speedIndex] ?? 1;
  const isConnected = status === 'connected' && connectedCode !== null;
  const isCasting = isConnected && sourceType !== 'none' && !showSourcePicker;

  // Keep phone screen awake automatically while casting
  useWakeLock(isCasting);

  // Refs for clean sync without recreating callbacks
  const subSettingsRef = useRef(subSettings);
  subSettingsRef.current = subSettings;

  const stateSnapshotRef = useRef({
    sourceType,
    title,
    isPlaying,
    currentTime,
    duration,
    playbackRate,
    volume,
  });
  stateSnapshotRef.current = {
    sourceType,
    title,
    isPlaying,
    currentTime,
    duration,
    playbackRate,
    volume,
  };

  const disposeCapture = useCallback(() => {
    if (captureRef.current) {
      captureRef.current.dispose();
      captureRef.current = null;
    }
    senderRef.current?.stopMediaStream();
  }, []);

  const broadcastState = useCallback(
    (overrides?: Partial<typeof stateSnapshotRef.current> & { directUrl?: string; youtubeId?: string }) => {
      const snap = { ...stateSnapshotRef.current, ...overrides };
      senderRef.current?.send({
        type: 'playback_state',
        state: {
          sourceType: snap.sourceType,
          title: snap.title,
          isPlaying: snap.isPlaying,
          currentTime: snap.currentTime,
          duration: snap.duration,
          playbackRate: snap.playbackRate,
          volume: snap.volume,
          directUrl: overrides?.directUrl,
          youtubeId: overrides?.youtubeId,
        },
      });
    },
    []
  );

  const sendOsd = useCallback((kind: OsdEvent['kind'], label: string, detail?: string) => {
    senderRef.current?.send({
      type: 'osd_event',
      event: { kind, label, detail, timestamp: Date.now() },
    });
  }, []);

  // Initialize PeerJS Phone Sender with React StrictMode cancellation guard
  useEffect(() => {
    let cancelled = false;

    const sender = new PhoneCastSender({
      onStatusChange: (nextStatus, message, nextErrorCode) => {
        if (cancelled) return;
        setStatus(nextStatus);
        setStatusMessage(message ?? null);
        setErrorCode(nextErrorCode ?? null);
      },
      onConnected: (tvCode) => {
        if (cancelled) return;
        setConnectedCode(tvCode);
        setLastTvCode(tvCode);
        setErrorCode(null);
        setMediaError(null);
        triggerHaptic([10, 30, 12]);
      },
      onDisconnected: () => {
        if (cancelled) return;
        setConnectedCode(null);
        setDimmerOpen(false);
        setSubtitleDrawerOpen(false);
        disposeCapture();
        setSourceType('none');
        setShowSourcePicker(true);
      },
      onMessage: (msg: CastMessage) => {
        if (cancelled) return;
        if (msg.type === 'tv_feedback') {
          if (typeof msg.currentTime === 'number') setCurrentTime(msg.currentTime);
          if (typeof msg.duration === 'number') setDuration(msg.duration);
          if (typeof msg.isPlaying === 'boolean') setIsPlaying(msg.isPlaying);
          if (msg.error) setMediaError(msg.error);
          return;
        }

        // Bidirectional commands triggered from Android TV remote D-pad / Cinema OSD
        if (msg.type === 'tv_remote_cmd') {
          const snap = stateSnapshotRef.current;

          if (msg.action === 'toggle-play') {
            if (snap.sourceType === 'local' && captureRef.current) {
              const v = captureRef.current.videoEl;
              if (v.paused) {
                v.play().catch(() => {});
                setIsPlaying(true);
                broadcastState({ isPlaying: true, currentTime: v.currentTime });
              } else {
                v.pause();
                setIsPlaying(false);
                broadcastState({ isPlaying: false, currentTime: v.currentTime });
              }
            } else if (snap.sourceType === 'url') {
              const nextPlaying = !snap.isPlaying;
              setIsPlaying(nextPlaying);
              broadcastState({ isPlaying: nextPlaying });
            }
            return;
          }

          if (msg.action === 'seek-delta' && typeof msg.value === 'number') {
            const delta = msg.value;
            if (snap.sourceType === 'local' && captureRef.current) {
              const v = captureRef.current.videoEl;
              const maxDur = Number.isFinite(v.duration) ? v.duration : snap.duration;
              const nextTime = Math.max(
                0,
                maxDur > 0 ? Math.min(maxDur, v.currentTime + delta) : v.currentTime + delta
              );
              v.currentTime = nextTime;
              setCurrentTime(nextTime);
              broadcastState({ currentTime: nextTime });
            } else if (snap.sourceType === 'url') {
              const nextTime = Math.max(
                0,
                snap.duration > 0
                  ? Math.min(snap.duration, snap.currentTime + delta)
                  : snap.currentTime + delta
              );
              setCurrentTime(nextTime);
              broadcastState({ currentTime: nextTime });
            }
            return;
          }

          if (msg.action === 'toggle-subtitles') {
            const nextSettings: SubtitleSettings = {
              ...subSettingsRef.current,
              enabled: !subSettingsRef.current.enabled,
            };
            setSubSettings(nextSettings);
            senderRef.current?.send({
              type: 'subtitle_settings',
              settings: nextSettings,
            });
            return;
          }

          if (msg.action === 'stop-cast') {
            disposeCapture();
            setSourceType('none');
            setTitle('');
            setIsPlaying(false);
            setCurrentTime(0);
            setDuration(0);
            setDimmerOpen(false);
            setSubtitleDrawerOpen(false);
            setShowSourcePicker(true);
          }
        }
      },
    });

    senderRef.current = sender;

    // Auto-connect immediately when opened via QR code (?pair=XXXX), safe across StrictMode remounts
    if (initialPairCode && isValidPairingCode(initialPairCode) && !manualDisconnectedRef.current) {
      sender.connect(initialPairCode);
    }

    return () => {
      cancelled = true;
      disposeCapture();
      sender.destroy();
      senderRef.current = null;
    };
  }, [initialPairCode, disposeCapture, broadcastState]);

  const connectToCode = useCallback((code: string) => {
    if (!isValidPairingCode(code)) {
      setStatus('error');
      setErrorCode('invalid-code');
      setStatusMessage('أدخل كود الربط المكوّن من 4 أرقام الظاهر على التلفاز.');
      return;
    }
    manualDisconnectedRef.current = false;
    setErrorCode(null);
    setStatusMessage(null);
    senderRef.current?.connect(code);
  }, []);

  // Keyboard support for pairing keypad
  useEffect(() => {
    if (isConnected) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key >= '0' && e.key <= '9') {
        setCodeInput((prev) => {
          if (prev.length >= 4) return prev;
          const next = prev + e.key;
          if (next.length === 4) {
            window.setTimeout(() => connectToCode(next), 120);
          }
          return next;
        });
      } else if (e.key === 'Backspace') {
        setCodeInput((prev) => prev.slice(0, -1));
      } else if (e.key === 'Enter' && codeInput.length === 4) {
        connectToCode(codeInput);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isConnected, codeInput, connectToCode]);

  const handleDigitPress = (digit: string) => {
    if (status === 'connecting') return;
    setCodeInput((prev) => {
      if (prev.length >= 4) return prev;
      const next = prev + digit;
      if (next.length === 4) {
        window.setTimeout(() => connectToCode(next), 140);
      }
      return next;
    });
  };

  // Start Local File Silent Capture Engine
  const handleLocalFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !senderRef.current) return;

    setMediaError(null);
    setIsPreparingFile(true);
    disposeCapture();

    try {
      const session = await createSilentCaptureSession(
        file,
        hiddenVideoHostRef.current,
        volume,
        privateListening
      );
      captureRef.current = session;

      const videoEl = session.videoEl;
      videoEl.playbackRate = playbackRate;

      // Keep Phone UI and TV Subtitle clock synced with hidden <video>
      const syncFromVideo = () => {
        const cur = videoEl.currentTime;
        const dur = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
        const playing = !videoEl.paused;
        setCurrentTime(cur);
        setDuration(dur);
        setIsPlaying(playing);
        senderRef.current?.send({
          type: 'playback_state',
          state: {
            sourceType: 'local',
            title: file.name,
            isPlaying: playing,
            currentTime: cur,
            duration: dur,
            playbackRate: videoEl.playbackRate,
            volume: stateSnapshotRef.current.volume,
          },
        });
      };

      videoEl.addEventListener('timeupdate', syncFromVideo);
      videoEl.addEventListener('play', syncFromVideo);
      videoEl.addEventListener('pause', syncFromVideo);
      videoEl.addEventListener('seeked', syncFromVideo);

      setSourceType('local');
      setTitle(file.name);
      setDuration(session.duration);
      setCurrentTime(0);
      setIsPlaying(true);
      setShowSourcePicker(false);

      await senderRef.current.streamMedia(session.combinedStream);

      broadcastState({
        sourceType: 'local',
        title: file.name,
        isPlaying: true,
        currentTime: 0,
        duration: session.duration,
        playbackRate,
        volume,
      });

      // Re-sync already-loaded subtitles if any
      if (subtitles.length > 0) {
        senderRef.current.send({
          type: 'subtitles_load',
          cues: subtitles,
          settings: subSettings,
        });
      }

      sendOsd('play', 'بدأ البث', file.name);
      triggerHaptic([10, 25, 10]);
    } catch (err) {
      setMediaError(
        err instanceof Error ? err.message : 'تعذر بدء بث ملف الفيديو. حاول بملف MP4 أو WebM.'
      );
    } finally {
      setIsPreparingFile(false);
    }
  };

  // Start Direct URL / YouTube cast
  const handleCastDirectUrl = (e: React.FormEvent) => {
    e.preventDefault();
    setMediaError(null);

    const parsed = parseDirectMediaUrl(directUrlInput);
    if (!parsed.valid) {
      setMediaError(parsed.error);
      return;
    }

    disposeCapture();
    setPrivateListening(false);
    setCurrentTime(0);
    setDuration(0);
    setIsPlaying(true);
    setTitle(parsed.title);
    setSourceType(parsed.kind);
    setShowSourcePicker(false);

    broadcastState({
      sourceType: parsed.kind,
      title: parsed.title,
      isPlaying: true,
      currentTime: 0,
      duration: 0,
      playbackRate,
      volume,
      directUrl: parsed.kind === 'url' ? parsed.url : undefined,
      youtubeId: parsed.kind === 'youtube' ? parsed.youtubeId : undefined,
    });

    if (subtitles.length > 0) {
      senderRef.current?.send({
        type: 'subtitles_load',
        cues: subtitles,
        settings: subSettings,
      });
    }

    sendOsd('play', 'بدأ البث', parsed.title);
    triggerHaptic([8, 24, 8]);
  };

  // Remote Transport Controls
  const handleTogglePlay = () => {
    if (sourceType === 'local' && captureRef.current) {
      const v = captureRef.current.videoEl;
      if (v.paused) {
        v.play().catch(() => {});
        setIsPlaying(true);
        sendOsd('play', 'تشغيل');
      } else {
        v.pause();
        setIsPlaying(false);
        sendOsd('pause', 'إيقاف مؤقت');
      }
      return;
    }

    if (sourceType === 'url') {
      const next = !isPlaying;
      setIsPlaying(next);
      senderRef.current?.send({
        type: 'direct_media_cmd',
        action: next ? 'play' : 'pause',
      });
      sendOsd(next ? 'play' : 'pause', next ? 'تشغيل' : 'إيقاف مؤقت');
    }
  };

  const handleSeek = (seconds: number, osdDelta?: number) => {
    const clamped = Math.max(0, duration > 0 ? Math.min(duration, seconds) : seconds);
    setCurrentTime(clamped);

    if (sourceType === 'local' && captureRef.current) {
      captureRef.current.videoEl.currentTime = clamped;
      broadcastState({ currentTime: clamped });
    } else if (sourceType === 'url') {
      senderRef.current?.send({
        type: 'direct_media_cmd',
        action: 'seek',
        value: clamped,
      });
    }

    if (osdDelta !== undefined) {
      sendOsd(
        osdDelta > 0 ? 'seek_fwd' : 'seek_bwd',
        osdDelta > 0 ? 'تقديم' : 'ترجيع',
        `${osdDelta > 0 ? '+' : ''}${osdDelta}s`
      );
    }
  };

  const handleVolumeChange = (nextVolume: number) => {
    const clamped = Math.min(1, Math.max(0, nextVolume));
    setVolume(clamped);

    if (sourceType === 'local' && captureRef.current) {
      captureRef.current.setVolume(clamped);
      broadcastState({ volume: clamped });
    } else if (sourceType === 'url') {
      senderRef.current?.send({
        type: 'direct_media_cmd',
        action: 'volume',
        value: clamped,
      });
    }

    sendOsd('volume', 'الصوت', `${Math.round(clamped * 100)}%`);
  };

  const handleSpeedChange = (_ratio: number, idx?: number) => {
    const nextIdx = idx ?? 1;
    const nextRate = PLAYBACK_SPEEDS[nextIdx] ?? 1;
    setSpeedIndex(nextIdx);

    if (sourceType === 'local' && captureRef.current) {
      captureRef.current.videoEl.playbackRate = nextRate;
      broadcastState({ playbackRate: nextRate });
    } else if (sourceType === 'url') {
      senderRef.current?.send({
        type: 'direct_media_cmd',
        action: 'speed',
        value: nextRate,
      });
    }

    sendOsd('speed', 'سرعة العرض', formatSpeedLabel(nextRate));
  };

  const handleTogglePrivateListening = () => {
    const next = !privateListening;
    setPrivateListening(next);
    triggerHaptic(6);
    if (captureRef.current) {
      captureRef.current.setPrivateListening(next);
    }
  };

  const handleLoadSubtitles = (cues: SubtitleCue[], filename: string, encoding: string) => {
    const nextSettings: SubtitleSettings = {
      ...subSettings,
      enabled: true,
      filename,
    };
    setSubtitles(cues);
    setSubSettings(nextSettings);
    setDetectedEncoding(encoding);
    senderRef.current?.send({
      type: 'subtitles_load',
      cues,
      settings: nextSettings,
    });
  };

  const handleUpdateSubtitleSettings = (partial: Partial<SubtitleSettings>) => {
    const next = { ...subSettings, ...partial };
    setSubSettings(next);
    senderRef.current?.send({
      type: 'subtitle_settings',
      settings: next,
    });
  };

  const handleClearSubtitles = () => {
    const cleared: SubtitleSettings = {
      ...subSettings,
      filename: '',
      offsetSec: 0,
    };
    setSubtitles([]);
    setSubSettings(cleared);
    setDetectedEncoding(null);
    senderRef.current?.send({
      type: 'subtitles_load',
      cues: [],
      settings: cleared,
    });
  };

  const handleChangeMovie = () => {
    disposeCapture();
    setSourceType('none');
    setTitle('');
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setDimmerOpen(false);
    setShowSourcePicker(true);
    senderRef.current?.send({ type: 'media_stop' });
  };

  const handleDisconnectTv = () => {
    manualDisconnectedRef.current = true;
    disposeCapture();
    senderRef.current?.disconnect(true);
    setConnectedCode(null);
    setSourceType('none');
    setShowSourcePicker(true);
    setCodeInput('');
  };

  const handleSwitchToTvSafe = () => {
    disposeCapture();
    senderRef.current?.destroy();
    onSwitchToTv();
  };

  // === VIEW 1: FAST PAIRING KEYPAD ===
  if (!isConnected) {
    return (
      <main
        data-state="phone-pairing"
        className="flex min-h-screen w-full flex-col justify-between bg-[#040508] px-5 py-6 sm:px-8 sm:py-8"
      >
        <div ref={hiddenVideoHostRef} className="sr-only" aria-hidden="true" />

        {/* Quiet Top Bar */}
        <header className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="text-lg font-bold text-[#F5F5F7]">بثّ الدار</span>
            <span className="text-xs text-[#F5F5F7]/35" aria-hidden="true">
              ·
            </span>
            <span className="text-xs font-medium text-[#F5F5F7]/55">وضع الجوال</span>
          </div>
          <PWAInstallButton />
        </header>

        {/* Centered Responsive Pairing Console */}
        <section className="mx-auto my-auto grid w-full max-w-5xl grid-cols-1 items-center gap-8 py-6 lg:grid-cols-12 lg:gap-12">
          {/* Guidance & Last TV Card */}
          <div className="flex flex-col text-center lg:col-span-5 lg:text-right">
            <p className="text-xs font-medium text-[#7AB8FF]">الربط السريع بالتلفاز</p>
            <h1 className="mt-2 text-2xl font-bold text-[#F5F5F7] sm:text-3xl">
              أدخل كود شاشة التلفاز
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-[#F5F5F7]/60">
              افتح «بثّ الدار» على متصفح التلفاز وأدخل الأرقام الأربعة الظاهرة أمامك للاتصال المباشر.
            </p>

            {/* Quick Reconnect Last TV Card */}
            {lastTvCode && (
              <SpringButton
                pressScale={0.97}
                disabled={status === 'connecting'}
                onClick={() => {
                  setCodeInput(lastTvCode);
                  connectToCode(lastTvCode);
                }}
                className="mt-6 flex min-h-[64px] w-full items-center justify-between gap-4 rounded-2xl border border-white/8 bg-[#0E111A] px-5 py-3.5 text-right transition-colors hover:border-[#7AB8FF]/45"
              >
                <div className="flex items-center gap-3.5">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#040508] text-[#7AB8FF]">
                    <Tv className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-[#F5F5F7]">الاتصال بآخر تلفاز</p>
                    <p className="text-xs text-[#F5F5F7]/50">ربط فوري بضغطة واحدة</p>
                  </div>
                </div>
                <span
                  dir="ltr"
                  className="font-mono-num text-lg font-bold tracking-widest text-[#7AB8FF] tabular-nums"
                >
                  {lastTvCode}
                </span>
              </SpringButton>
            )}

            {/* Honest connection status / diagnostic error banner */}
            {statusMessage && (
              <div
                role={status === 'error' ? 'alert' : 'status'}
                data-testid="phone-status-banner"
                data-status={status}
                data-error-code={errorCode ?? ''}
                className={`mt-5 rounded-2xl border px-4 py-3 text-xs font-medium leading-relaxed ${
                  status === 'error'
                    ? 'border-rose-400/25 bg-[#0E111A] text-rose-300'
                    : 'border-[#7AB8FF]/25 bg-[#0E111A] text-[#7AB8FF]'
                }`}
              >
                <p>{statusMessage}</p>
              </div>
            )}
          </div>

          {/* 4-Digit Slots + Tactile Spring Keypad */}
          <div className="mx-auto w-full max-w-sm rounded-3xl border border-white/8 bg-[#0E111A] p-6 lg:col-span-7 lg:max-w-md lg:p-7">
            {/* 4-digit LTR code display */}
            <div
              dir="ltr"
              aria-label={`الكود المدخل ${codeInput || 'فارغ'}`}
              data-testid="pairing-code-slots"
              className="mb-6 grid grid-cols-4 gap-3"
            >
              {[0, 1, 2, 3].map((slotIdx) => {
                const digit = codeInput[slotIdx] ?? '';
                const isActive = codeInput.length === slotIdx;
                return (
                  <div
                    key={slotIdx}
                    className={`flex h-16 items-center justify-center rounded-2xl border font-mono-num text-3xl font-bold tabular-nums transition-colors ${
                      digit
                        ? 'border-[#7AB8FF]/55 bg-[#040508] text-[#F5F5F7]'
                        : isActive
                        ? 'border-white/25 bg-[#040508] text-[#F5F5F7]/30'
                        : 'border-white/8 bg-[#040508] text-[#F5F5F7]/20'
                    }`}
                  >
                    {digit || '·'}
                  </div>
                );
              })}
            </div>

            {/* Tactile Numeric Keypad (LTR layout 1-2-3 / 4-5-6 / 7-8-9 / Clear-0-Del) */}
            <div dir="ltr" className="grid grid-cols-3 gap-2.5">
              {KEYPAD_ROWS.flat().map((digit) => (
                <SpringButton
                  key={digit}
                  pressScale={0.92}
                  hapticMs={6}
                  disabled={status === 'connecting'}
                  onClick={() => handleDigitPress(digit)}
                  aria-label={`الرقم ${digit}`}
                  className="flex h-14 items-center justify-center rounded-2xl border border-white/8 bg-[#040508] font-mono-num text-2xl font-semibold text-[#F5F5F7] tabular-nums transition-colors hover:border-white/20"
                >
                  {digit}
                </SpringButton>
              ))}

              <SpringButton
                pressScale={0.92}
                hapticMs={5}
                disabled={status === 'connecting' || codeInput.length === 0}
                onClick={() => setCodeInput('')}
                className="flex h-14 items-center justify-center rounded-2xl border border-white/8 bg-[#040508] text-xs font-semibold text-[#F5F5F7]/65 transition-colors hover:text-[#F5F5F7] disabled:opacity-35"
              >
                مسح
              </SpringButton>

              <SpringButton
                pressScale={0.92}
                hapticMs={6}
                disabled={status === 'connecting'}
                onClick={() => handleDigitPress('0')}
                aria-label="الرقم 0"
                className="flex h-14 items-center justify-center rounded-2xl border border-white/8 bg-[#040508] font-mono-num text-2xl font-semibold text-[#F5F5F7] tabular-nums transition-colors hover:border-white/20"
              >
                0
              </SpringButton>

              <SpringButton
                pressScale={0.92}
                hapticMs={5}
                disabled={status === 'connecting' || codeInput.length === 0}
                onClick={() => setCodeInput((prev) => prev.slice(0, -1))}
                aria-label="حذف آخر رقم"
                className="flex h-14 items-center justify-center rounded-2xl border border-white/8 bg-[#040508] text-[#F5F5F7]/70 transition-colors hover:text-[#F5F5F7] disabled:opacity-35"
              >
                <Delete className="h-5 w-5" aria-hidden="true" />
              </SpringButton>
            </div>

            <SpringButton
              pressScale={0.96}
              disabled={status === 'connecting' || codeInput.length < 4}
              onClick={() => connectToCode(codeInput)}
              className="mt-4 flex min-h-[52px] w-full items-center justify-center rounded-2xl bg-[#F5F5F7] text-sm font-bold text-[#040508] transition-colors disabled:border disabled:border-white/8 disabled:bg-[#040508] disabled:text-[#F5F5F7]/35"
            >
              {status === 'connecting' ? 'جارٍ الاتصال بالتلفاز...' : 'اتصال بالتلفاز'}
            </SpringButton>
          </div>
        </section>

        <footer className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 text-xs text-[#F5F5F7]/35">
          <span>تأكد أن الجوال والتلفاز متصلان بنفس شبكة Wi-Fi المنزلية.</span>
          <button
            type="button"
            onClick={handleSwitchToTvSafe}
            className="min-h-[38px] px-1 text-xs font-medium text-[#F5F5F7] opacity-45 transition-opacity hover:opacity-85 whitespace-nowrap"
          >
            فتح كشاشة تلفاز
          </button>
        </footer>
      </main>
    );
  }

  // === VIEW 2: CONNECTED SOURCE PICKER ===
  if (showSourcePicker || sourceType === 'none') {
    return (
      <main
        data-state="phone-source-picker"
        className="flex min-h-screen w-full flex-col justify-between bg-[#040508] px-5 py-6 sm:px-8 sm:py-8"
      >
        <div ref={hiddenVideoHostRef} className="sr-only" aria-hidden="true" />

        {/* Status Header */}
        <header className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400"
            />
            <span className="text-sm font-semibold text-[#F5F5F7]">متصل بالتلفاز</span>
            <span className="text-xs text-[#F5F5F7]/35" aria-hidden="true">
              ·
            </span>
            <span dir="ltr" className="font-mono-num text-xs font-medium text-[#7AB8FF] tabular-nums">
              {connectedCode}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <PWAInstallButton />
            <button
              type="button"
              onClick={handleDisconnectTv}
              aria-label="قطع الاتصال بالتلفاز"
              className="flex min-h-[42px] items-center gap-1.5 rounded-xl border border-white/8 bg-[#0E111A] px-3 text-xs font-medium text-[#F5F5F7]/75 hover:text-[#F5F5F7]"
            >
              <Unplug className="h-3.5 w-3.5" aria-hidden="true" />
              <span>فصل</span>
            </button>
          </div>
        </header>

        {/* Source Picker Card */}
        <section className="mx-auto my-auto w-full max-w-2xl py-8">
          <div className="mb-6 text-center">
            <h1 className="text-2xl font-bold text-[#F5F5F7] sm:text-3xl">
              اختر ما تريد بثّه للتلفاز
            </h1>
            <p className="mt-2 text-sm text-[#F5F5F7]/60">
              يعمل الفيلم بصمت تام على جوالك وينطلق الصوت والصورة مباشرة على شاشة التلفاز.
            </p>
          </div>

          {/* 2-Tab Segmented Switcher */}
          <div
            role="tablist"
            aria-label="مصدر البث"
            className="mb-5 grid grid-cols-2 gap-1.5 rounded-2xl border border-white/8 bg-[#0E111A] p-1.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={pickerTab === 'local'}
              onClick={() => {
                setPickerTab('local');
                setMediaError(null);
              }}
              className={`flex min-h-[46px] items-center justify-center gap-2 rounded-xl text-sm font-semibold transition-colors ${
                pickerTab === 'local'
                  ? 'bg-[#F5F5F7] text-[#040508]'
                  : 'text-[#F5F5F7]/65 hover:text-[#F5F5F7]'
              }`}
            >
              <Film className="h-4 w-4" aria-hidden="true" />
              <span>ملف من جوالي</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={pickerTab === 'url'}
              onClick={() => {
                setPickerTab('url');
                setMediaError(null);
              }}
              className={`flex min-h-[46px] items-center justify-center gap-2 rounded-xl text-sm font-semibold transition-colors ${
                pickerTab === 'url'
                  ? 'bg-[#F5F5F7] text-[#040508]'
                  : 'text-[#F5F5F7]/65 hover:text-[#F5F5F7]'
              }`}
            >
              <Link2 className="h-4 w-4" aria-hidden="true" />
              <span>رابط مباشر</span>
            </button>
          </div>

          {/* Tab Panel */}
          <div className="rounded-3xl border border-white/8 bg-[#0E111A] p-6 sm:p-8">
            {pickerTab === 'local' ? (
              <div className="flex flex-col items-center text-center">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/*"
                  onChange={(e) => void handleLocalFileSelected(e)}
                  className="sr-only"
                  aria-label="اختيار ملف فيديو من الجهاز"
                />

                <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/8 bg-[#040508] text-[#7AB8FF]">
                  <Upload className="h-7 w-7" aria-hidden="true" />
                </div>

                <h2 className="mt-5 text-lg font-bold text-[#F5F5F7]">
                  اختر فيلماً أو مقطع فيديو من جهازك
                </h2>
                <p className="mt-2 max-w-md text-xs leading-relaxed text-[#F5F5F7]/55">
                  لا يتم رفع الملف لأي خادم — ينتقل البث مباشرة بين جوالك والتلفاز عبر الواي فاي المحلي مع عزل الصوت عن سماعة الجوال.
                </p>

                <SpringButton
                  pressScale={0.96}
                  disabled={isPreparingFile}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-7 flex min-h-[54px] w-full max-w-xs items-center justify-center gap-2.5 rounded-2xl bg-[#F5F5F7] px-6 text-sm font-bold text-[#040508] disabled:opacity-50"
                >
                  <Film className="h-4 w-4" aria-hidden="true" />
                  <span>{isPreparingFile ? 'جارٍ تجهيز البث الصامت...' : 'اختيار ملف فيديو'}</span>
                </SpringButton>
              </div>
            ) : (
              <form onSubmit={handleCastDirectUrl} className="space-y-4">
                <div>
                  <label
                    htmlFor="direct-media-url"
                    className="mb-2 block text-sm font-medium text-[#F5F5F7]"
                  >
                    رابط فيديو مباشر (.mp4 / .webm) أو رابط YouTube
                  </label>
                  <input
                    id="direct-media-url"
                    type="url"
                    dir="ltr"
                    value={directUrlInput}
                    onChange={(e) => {
                      setDirectUrlInput(e.target.value);
                      if (mediaError) setMediaError(null);
                    }}
                    placeholder="https://example.com/movie.mp4 or https://youtu.be/..."
                    className="h-13 w-full rounded-2xl border border-white/10 bg-[#040508] px-4 text-left font-mono-num text-sm text-[#F5F5F7] placeholder:text-[#F5F5F7]/30 focus:border-[#7AB8FF]"
                  />
                </div>

                <SpringButton
                  type="submit"
                  pressScale={0.96}
                  className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-[#F5F5F7] text-sm font-bold text-[#040508]"
                >
                  <Play className="h-4 w-4" aria-hidden="true" />
                  <span>بث الرابط إلى التلفاز</span>
                </SpringButton>
              </form>
            )}

            {mediaError && (
              <p
                role="alert"
                className="mt-4 rounded-xl border border-rose-400/25 bg-[#040508] px-4 py-3 text-xs font-medium text-rose-300"
              >
                {mediaError}
              </p>
            )}
          </div>
        </section>

        <footer className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-2 text-xs text-[#F5F5F7]/35">
          <span>يدعم أيضاً إضافة ملفات الترجمة العربية (.srt و .vtt) بعد بدء البث.</span>
          <button
            type="button"
            onClick={handleSwitchToTvSafe}
            className="min-h-[38px] px-1 text-xs font-medium text-[#F5F5F7] opacity-45 transition-opacity hover:opacity-85 whitespace-nowrap"
          >
            فتح كشاشة تلفاز
          </button>
        </footer>
      </main>
    );
  }

  // === VIEW 3: 120FPS TACTILE REMOTE (Single Clean Screen) ===
  const isYoutube = sourceType === 'youtube';

  return (
    <main
      data-state="phone-remote"
      className="flex min-h-screen w-full flex-col justify-between bg-[#040508] px-5 py-5 sm:px-8 sm:py-7"
    >
      <div ref={hiddenVideoHostRef} className="sr-only" aria-hidden="true" />

      {/* 1. Status Header: Live Green Dot + Title + Change Movie + AMOLED Dimmer */}
      <header className="mx-auto flex w-full max-w-4xl items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
            />
            <span className="text-xs font-medium text-[#F5F5F7]/75 whitespace-nowrap">
              متصل بالتلفاز
            </span>
            <span className="text-xs text-[#F5F5F7]/30" aria-hidden="true">
              ·
            </span>
            <span dir="ltr" className="font-mono-num text-xs text-[#7AB8FF] tabular-nums">
              {connectedCode}
            </span>
          </div>
          <h1
            dir="ltr"
            className="mt-1 truncate text-right text-sm font-semibold text-[#F5F5F7] sm:text-base"
          >
            {title}
          </h1>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <SpringButton
            pressScale={0.94}
            onClick={handleChangeMovie}
            className="min-h-[44px] rounded-xl border border-white/8 bg-[#0E111A] px-3.5 text-xs font-semibold text-[#F5F5F7]/85 transition-colors hover:border-white/20 whitespace-nowrap"
          >
            تغيير الفيلم
          </SpringButton>

          <SpringButton
            pressScale={0.92}
            onClick={() => setDimmerOpen(true)}
            aria-label="تعتيم الشاشة AMOLED"
            title="تعتيم الشاشة AMOLED"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/8 bg-[#0E111A] px-3 text-xs font-medium text-[#7AB8FF] transition-colors hover:border-[#7AB8FF]/45"
          >
            <Moon className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline whitespace-nowrap">تعتيم AMOLED</span>
          </SpringButton>
        </div>
      </header>

      {/* Main Tactile Remote Deck */}
      <section className="mx-auto my-auto grid w-full max-w-4xl grid-cols-1 gap-6 py-6 lg:grid-cols-12 lg:items-center lg:gap-8">
        {/* Left/Top: Elastic Silk Scrubber + Physical Transport Controls */}
        <div className="flex flex-col justify-between rounded-3xl border border-white/8 bg-[#0E111A] p-6 sm:p-7 lg:col-span-7">
          {isYoutube ? (
            <div className="py-6 text-center">
              <p className="text-sm font-semibold text-[#F5F5F7]">
                يُعرض مقطع YouTube مباشرة على شاشة التلفاز
              </p>
              <p className="mt-2 text-xs text-[#F5F5F7]/55">
                يمكنك إرسال ترجمة خارجية أو تفعيل وضع التعتيم AMOLED أو اختيار فيلم آخر في أي وقت.
              </p>
            </div>
          ) : (
            <>
              {/* 2. Elastic Silk Scrubber */}
              <div>
                <ElasticSilkScrubber
                  currentTime={currentTime}
                  duration={duration}
                  disabled={duration <= 0}
                  onSeek={(sec) => handleSeek(sec)}
                />
              </div>

              {/* 3. Physical Transport Controls (-10s | Play/Pause | +10s) */}
              <div
                dir="ltr"
                className="mt-7 flex items-center justify-center gap-6 sm:gap-9"
              >
                <SpringButton
                  pressScale={0.9}
                  recoilX={-7}
                  hapticMs={6}
                  onClick={() => handleSeek(currentTime - 10, -10)}
                  aria-label="ترجيع 10 ثوانٍ"
                  className="flex h-15 w-15 flex-col items-center justify-center rounded-2xl border border-white/8 bg-[#040508] text-[#F5F5F7] transition-colors hover:border-white/20"
                >
                  <RotateCcw className="h-5 w-5 text-[#F5F5F7]/85" aria-hidden="true" />
                  <span className="mt-0.5 font-mono-num text-[11px] font-semibold text-[#F5F5F7]/70">
                    -10ث
                  </span>
                </SpringButton>

                <SpringButton
                  pressScale={0.92}
                  hapticMs={9}
                  onClick={handleTogglePlay}
                  aria-label={isPlaying ? 'إيقاف مؤقت' : 'تشغيل'}
                  className="flex h-20 w-20 items-center justify-center rounded-full bg-[#F5F5F7] text-[#040508]"
                >
                  {isPlaying ? (
                    <Pause className="h-8 w-8 fill-current" aria-hidden="true" />
                  ) : (
                    <Play className="h-8 w-8 translate-x-0.5 fill-current" aria-hidden="true" />
                  )}
                </SpringButton>

                <SpringButton
                  pressScale={0.9}
                  recoilX={7}
                  hapticMs={6}
                  onClick={() => handleSeek(currentTime + 10, 10)}
                  aria-label="تقديم 10 ثوانٍ"
                  className="flex h-15 w-15 flex-col items-center justify-center rounded-2xl border border-white/8 bg-[#040508] text-[#F5F5F7] transition-colors hover:border-white/20"
                >
                  <RotateCw className="h-5 w-5 text-[#F5F5F7]/85" aria-hidden="true" />
                  <span className="mt-0.5 font-mono-num text-[11px] font-semibold text-[#F5F5F7]/70">
                    +10ث
                  </span>
                </SpringButton>
              </div>
            </>
          )}
        </div>

        {/* Right/Bottom: 4. Elastic Notch Sliders + 5. Subtitles & Private Listening */}
        <div className="flex flex-col gap-5 rounded-3xl border border-white/8 bg-[#0E111A] p-6 sm:p-7 lg:col-span-5">
          {/* Volume Notch Slider */}
          <NotchSlider
            label="مستوى صوت التلفاز"
            valueLabel={`${Math.round(volume * 100)}%`}
            value={volume}
            disabled={isYoutube}
            onChange={(r) => handleVolumeChange(r)}
            ariaLabel="التحكم بمستوى صوت التلفاز"
            testId="volume-slider"
          />

          <div className="h-px w-full bg-white/8" aria-hidden="true" />

          {/* Playback Speed Magnetic Notch Slider */}
          <NotchSlider
            label="سرعة العرض"
            valueLabel={formatSpeedLabel(playbackRate)}
            value={speedIndex / (PLAYBACK_SPEEDS.length - 1)}
            notches={SPEED_LABELS}
            disabled={isYoutube}
            onChange={handleSpeedChange}
            ariaLabel="التحكم بسرعة العرض"
            testId="speed-slider"
          />

          <div className="h-px w-full bg-white/8" aria-hidden="true" />

          {/* Subtitle Drawer Button */}
          <SpringButton
            pressScale={0.96}
            onClick={() => setSubtitleDrawerOpen(true)}
            className="flex min-h-[52px] w-full items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#040508] px-4 py-3 text-sm font-semibold text-[#F5F5F7] transition-colors hover:border-[#7AB8FF]/45"
          >
            <span className="flex items-center gap-2.5">
              <Captions className="h-5 w-5 text-[#7AB8FF]" aria-hidden="true" />
              <span>CC الترجمة</span>
            </span>
            <span className="max-w-[140px] truncate text-xs font-medium text-[#F5F5F7]/55">
              {subtitles.length > 0
                ? subSettings.enabled
                  ? `${subtitles.length} سطر`
                  : 'مخفية'
                : 'إضافة .srt / .vtt'}
            </span>
          </SpringButton>

          {/* Private Listening Toggle (Phone Headphones Option — OFF by default) */}
          {sourceType === 'local' && (
            <div className="flex items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2.5">
                <Headphones className="h-4 w-4 shrink-0 text-[#F5F5F7]/60" aria-hidden="true" />
                <span className="text-xs font-medium text-[#F5F5F7]/75">
                  تشغيل الصوت من الجوال أيضاً
                </span>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={privateListening}
                aria-label="تشغيل الصوت من الجوال أيضاً"
                onClick={handleTogglePrivateListening}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors ${
                  privateListening
                    ? 'border-[#7AB8FF]/55 bg-[#7AB8FF]/25'
                    : 'border-white/10 bg-[#040508]'
                }`}
              >
                <span
                  className="inline-block h-5 w-5 rounded-full bg-[#F5F5F7] will-change-transform"
                  style={{
                    transform: privateListening
                      ? 'translate3d(-22px, 0, 0)'
                      : 'translate3d(-4px, 0, 0)',
                    transition: 'transform 200ms cubic-bezier(0.16, 1, 0.3, 1)',
                  }}
                />
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-3 text-xs text-[#F5F5F7]/35">
        <span>الشاشة محمية من السكون أثناء البث</span>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={handleDisconnectTv}
            className="min-h-[36px] px-1 text-xs font-medium text-[#F5F5F7]/50 transition-colors hover:text-[#F5F5F7]"
          >
            قطع الاتصال
          </button>
          <button
            type="button"
            onClick={handleSwitchToTvSafe}
            className="min-h-[36px] px-1 text-xs font-medium text-[#F5F5F7] opacity-45 transition-opacity hover:opacity-85 whitespace-nowrap"
          >
            فتح كشاشة تلفاز
          </button>
        </div>
      </footer>

      {/* 100% Opaque Subtitle Drawer */}
      <SubtitleDrawer
        open={subtitleDrawerOpen}
        onClose={() => setSubtitleDrawerOpen(false)}
        settings={subSettings}
        cueCount={subtitles.length}
        detectedEncoding={detectedEncoding}
        onLoadSubtitles={handleLoadSubtitles}
        onUpdateSettings={handleUpdateSubtitleSettings}
        onClearSubtitles={handleClearSubtitles}
      />

      {/* Pure #000000 AMOLED Screen Saver */}
      <AmoledDimmer
        open={dimmerOpen}
        currentTime={currentTime}
        duration={duration}
        title={title}
        onUnlock={() => setDimmerOpen(false)}
      />
    </main>
  );
}
