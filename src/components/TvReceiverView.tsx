import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Captions,
  FastForward,
  Gauge,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  Rewind,
  RotateCcw,
  RotateCw,
  Smartphone,
  Square,
  Volume2,
} from 'lucide-react';
import { TvCastHost } from '../services/castPeer';
import { useTvNavigation } from '../hooks/useTvNavigation';
import type {
  CastMessage,
  OsdEvent,
  PlaybackState,
  SubtitleCue,
  SubtitleSettings,
  TvSignalingStatus,
} from '../types/cast';
import { buildPairUrl, formatTime } from '../utils/media';
import { findActiveSubtitleText } from '../utils/subtitles';
import { OdometerText } from './OdometerText';
import { QrCodeSvg } from './QrCodeSvg';
import { TvFocusRing } from './TvFocusRing';

interface TvReceiverViewProps {
  onSwitchToPhone: () => void;
}

const DEFAULT_PLAYBACK: PlaybackState = {
  sourceType: 'none',
  title: '',
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  playbackRate: 1,
  volume: 1,
};

const DEFAULT_SUBTITLE_SETTINGS: SubtitleSettings = {
  enabled: true,
  offsetSec: 0,
  fontSize: 'md',
  filename: '',
};

const SUBTITLE_SIZE_CLASSES = {
  sm: 'text-xl sm:text-2xl lg:text-[28px]',
  md: 'text-2xl sm:text-3xl lg:text-[36px]',
  lg: 'text-3xl sm:text-4xl lg:text-[46px]',
} as const;

export function TvReceiverView({ onSwitchToPhone }: TvReceiverViewProps) {
  const hostRef = useRef<TvCastHost | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const osdBadgeTimerRef = useRef<number | null>(null);
  const cinemaBarTimerRef = useRef<number | null>(null);
  const historyGuardedRef = useRef(false);

  // Scoped Focus Trap containers for spatial TV remote navigation
  const waitingScopeRef = useRef<HTMLDivElement | null>(null);
  const autoplayScopeRef = useRef<HTMLDivElement | null>(null);
  const cinemaOsdScopeRef = useRef<HTMLDivElement | null>(null);
  const exitModalScopeRef = useRef<HTMLDivElement | null>(null);
  const errorScopeRef = useRef<HTMLDivElement | null>(null);

  // Sync clock ref for razor-sharp subtitle & progress timing during WebRTC MediaStream playback
  const clockRef = useRef({
    baseTimeSec: 0,
    syncedAtMs: 0,
    isPlaying: false,
    playbackRate: 1,
  });

  const [pairingCode, setPairingCode] = useState<string>('0000');
  const [signalingStatus, setSignalingStatus] = useState<TvSignalingStatus>('connecting');
  const [signalingErrorCode, setSignalingErrorCode] = useState<string | null>(null);
  const [statusText, setStatusText] = useState<string>('جاري الاتصال بخادم الربط...');
  const [phoneConnected, setPhoneConnected] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false
  );

  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [playback, setPlayback] = useState<PlaybackState>(DEFAULT_PLAYBACK);
  const [displayTime, setDisplayTime] = useState(0);
  const [needsUserActivation, setNeedsUserActivation] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  const [subtitles, setSubtitles] = useState<SubtitleCue[]>([]);
  const [subSettings, setSubSettings] = useState<SubtitleSettings>(DEFAULT_SUBTITLE_SETTINGS);
  const [activeSubtitle, setActiveSubtitle] = useState<string | null>(null);

  // Transient 2-second OSD badge (play/pause/+10s/-10s/volume/speed/subtitle)
  const [osdBadge, setOsdBadge] = useState<OsdEvent | null>(null);
  const [osdBadgeVisible, setOsdBadgeVisible] = useState(false);

  // Interactive TV Cinema Bottom Control Bar (auto-hides after 4s of inactivity)
  const [cinemaOsdOpen, setCinemaOsdOpen] = useState(false);
  // 100% opaque Back-button Exit Confirmation Modal
  const [exitModalOpen, setExitModalOpen] = useState(false);

  const isCinemaActive =
    Boolean(remoteStream) ||
    (playback.sourceType === 'url' && Boolean(playback.directUrl)) ||
    (playback.sourceType === 'youtube' && Boolean(playback.youtubeId));

  // Track fullscreen changes
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen?.();
      } else {
        await document.exitFullscreen?.();
      }
    } catch {
      // Ignore fullscreen denial on restricted browsers
    }
  }, []);

  const showOsdBadge = useCallback((event: OsdEvent) => {
    setOsdBadge(event);
    setOsdBadgeVisible(true);
    if (osdBadgeTimerRef.current !== null) {
      window.clearTimeout(osdBadgeTimerRef.current);
    }
    osdBadgeTimerRef.current = window.setTimeout(() => {
      setOsdBadgeVisible(false);
    }, 2000);
  }, []);

  const clearCinemaBarTimer = useCallback(() => {
    if (cinemaBarTimerRef.current !== null) {
      window.clearTimeout(cinemaBarTimerRef.current);
      cinemaBarTimerRef.current = null;
    }
  }, []);

  const armCinemaBarAutoHide = useCallback(() => {
    clearCinemaBarTimer();
    cinemaBarTimerRef.current = window.setTimeout(() => {
      setCinemaOsdOpen(false);
    }, 4000);
  }, [clearCinemaBarTimer]);

  const openCinemaOsd = useCallback(() => {
    setCinemaOsdOpen(true);
    armCinemaBarAutoHide();
  }, [armCinemaBarAutoHide]);

  // Attempt unmuted playback; if TV browser blocks autoplay, show the OK remote activation button
  const attemptPlayVideo = useCallback(async (videoEl: HTMLVideoElement) => {
    setPlaybackError(null);
    videoEl.muted = false;
    try {
      await videoEl.play();
      setNeedsUserActivation(false);
    } catch {
      setNeedsUserActivation(true);
    }
  }, []);

  const handleActivateAudioAndFullscreen = useCallback(async () => {
    const videoEl = videoRef.current;
    if (videoEl) {
      videoEl.muted = false;
      try {
        await videoEl.play();
      } catch {
        // ignore secondary play error
      }
    }
    setNeedsUserActivation(false);

    const root = document.documentElement;
    if (!document.fullscreenElement && typeof root.requestFullscreen === 'function') {
      root.requestFullscreen().catch(() => {});
    }
  }, []);

  const handleStopCinema = useCallback(
    (notifyPhone = false) => {
      clearCinemaBarTimer();
      setCinemaOsdOpen(false);
      setExitModalOpen(false);
      setRemoteStream(null);
      setPlayback(DEFAULT_PLAYBACK);
      setDisplayTime(0);
      setNeedsUserActivation(false);
      setPlaybackError(null);
      setActiveSubtitle(null);
      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
        videoRef.current.removeAttribute('src');
      }
      if (notifyPhone) {
        hostRef.current?.send({ type: 'tv_remote_cmd', action: 'stop-cast' });
      }
    },
    [clearCinemaBarTimer]
  );

  // Bidirectional TV Remote Commands -> sent immediately to Phone (and applied directly for URL mode)
  const sendTogglePlay = useCallback(() => {
    if (needsUserActivation && playback.sourceType !== 'youtube') {
      void handleActivateAudioAndFullscreen();
      return;
    }

    const nextPlaying = !playback.isPlaying;
    setPlayback((prev) => ({ ...prev, isPlaying: nextPlaying }));
    clockRef.current.isPlaying = nextPlaying;
    clockRef.current.syncedAtMs = performance.now();

    if (playback.sourceType === 'url' && videoRef.current) {
      if (nextPlaying) {
        void attemptPlayVideo(videoRef.current);
      } else {
        videoRef.current.pause();
      }
    }

    hostRef.current?.send({ type: 'tv_remote_cmd', action: 'toggle-play' });
    showOsdBadge({
      kind: nextPlaying ? 'play' : 'pause',
      label: nextPlaying ? 'تشغيل' : 'إيقاف مؤقت',
      timestamp: Date.now(),
    });
  }, [
    needsUserActivation,
    playback.sourceType,
    playback.isPlaying,
    handleActivateAudioAndFullscreen,
    attemptPlayVideo,
    showOsdBadge,
  ]);

  const sendSeekDelta = useCallback(
    (deltaSec: number) => {
      if (playback.sourceType === 'url' && videoRef.current) {
        const nextTime = Math.max(
          0,
          Number.isFinite(videoRef.current.duration)
            ? Math.min(videoRef.current.duration, videoRef.current.currentTime + deltaSec)
            : videoRef.current.currentTime + deltaSec
        );
        videoRef.current.currentTime = nextTime;
        setDisplayTime(nextTime);
      } else {
        const estimated = Math.max(0, displayTime + deltaSec);
        clockRef.current.baseTimeSec = estimated;
        clockRef.current.syncedAtMs = performance.now();
        setDisplayTime(estimated);
      }

      hostRef.current?.send({
        type: 'tv_remote_cmd',
        action: 'seek-delta',
        value: deltaSec,
      });

      showOsdBadge({
        kind: deltaSec > 0 ? 'seek_fwd' : 'seek_bwd',
        label: deltaSec > 0 ? 'تقديم' : 'ترجيع',
        detail: `${deltaSec > 0 ? '+' : ''}${deltaSec}s`,
        timestamp: Date.now(),
      });
    },
    [playback.sourceType, displayTime, showOsdBadge]
  );

  const sendToggleSubtitles = useCallback(() => {
    const nextEnabled = !subSettings.enabled;
    setSubSettings((prev) => ({ ...prev, enabled: nextEnabled }));
    hostRef.current?.send({ type: 'tv_remote_cmd', action: 'toggle-subtitles' });
    showOsdBadge({
      kind: 'subtitle',
      label: nextEnabled ? 'إظهار الترجمة' : 'إخفاء الترجمة',
      timestamp: Date.now(),
    });
  }, [subSettings.enabled, showOsdBadge]);

  // Back / Escape / Backspace + Android TV `popstate` guard
  const handleBackAction = useCallback(() => {
    if (!isCinemaActive) {
      return;
    }
    if (exitModalOpen) {
      setExitModalOpen(false);
      return;
    }
    if (cinemaOsdOpen) {
      clearCinemaBarTimer();
      setCinemaOsdOpen(false);
      return;
    }
    // Pure playback -> show 100% opaque Cinema Exit Confirmation Dialog
    setExitModalOpen(true);
  }, [isCinemaActive, exitModalOpen, cinemaOsdOpen, clearCinemaBarTimer]);

  // History guard (`pushState` + `popstate`) so Android TV Back button does not exit TV Bro unexpectedly
  useEffect(() => {
    if (!isCinemaActive) {
      historyGuardedRef.current = false;
      return;
    }

    if (!historyGuardedRef.current) {
      try {
        window.history.pushState({ tvGuard: true }, '');
        historyGuardedRef.current = true;
      } catch {
        // ignore restricted history API
      }
    }

    const onPopState = () => {
      if (!isCinemaActive) return;
      // Re-push guard immediately so subsequent Back presses stay trapped cleanly in-app
      try {
        window.history.pushState({ tvGuard: true }, '');
      } catch {
        // ignore
      }
      handleBackAction();
    };

    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, [isCinemaActive, handleBackAction]);

  // Initialize PeerJS TV Host with React StrictMode cancellation guard
  useEffect(() => {
    let cancelled = false;

    const host = new TvCastHost({
      onCodeReady: (code) => {
        if (cancelled) return;
        setPairingCode(code);
      },
      onSignalingChange: (nextSignaling, message, errorCode) => {
        if (cancelled) return;
        setSignalingStatus(nextSignaling);
        setSignalingErrorCode(errorCode ?? null);
        if (message) setStatusText(message);
      },
      onPhoneConnected: () => {
        if (cancelled) return;
        setPhoneConnected(true);
        setSignalingStatus('phone-connected');
        setSignalingErrorCode(null);
        setStatusText('متصل بجوالك — اختر فيلماً من الجوال لبدء العرض');
      },
      onPhoneDisconnected: () => {
        if (cancelled) return;
        setPhoneConnected(false);
        handleStopCinema(false);
      },
      onRemoteStream: (stream) => {
        if (cancelled) return;
        setRemoteStream(stream);
        if (!stream) {
          setPlayback((prev) => (prev.sourceType === 'local' ? DEFAULT_PLAYBACK : prev));
        }
      },
      onMessage: (msg: CastMessage) => {
        if (cancelled) return;
        if (msg.type === 'playback_state') {
          const st = msg.state;
          setPlayback(st);
          setDisplayTime(st.currentTime);
          clockRef.current = {
            baseTimeSec: st.currentTime,
            syncedAtMs: performance.now(),
            isPlaying: st.isPlaying,
            playbackRate: st.playbackRate || 1,
          };
          if (videoRef.current && st.sourceType === 'local') {
            videoRef.current.volume = Math.min(1, Math.max(0, st.volume));
          }
          return;
        }

        if (msg.type === 'subtitles_load') {
          setSubtitles(msg.cues);
          setSubSettings(msg.settings);
          showOsdBadge({
            kind: 'subtitle',
            label: msg.cues.length > 0 ? 'تم تحميل الترجمة' : 'تمت إزالة الترجمة',
            detail: msg.settings.filename || undefined,
            timestamp: Date.now(),
          });
          return;
        }

        if (msg.type === 'subtitle_settings') {
          setSubSettings(msg.settings);
          return;
        }

        if (msg.type === 'osd_event') {
          showOsdBadge(msg.event);
          return;
        }

        if (msg.type === 'media_stop') {
          handleStopCinema(false);
          return;
        }

        if (msg.type === 'direct_media_cmd') {
          const v = videoRef.current;
          if (!v) return;
          if (msg.action === 'play') {
            void attemptPlayVideo(v);
          } else if (msg.action === 'pause') {
            v.pause();
          } else if (msg.action === 'seek' && typeof msg.value === 'number') {
            v.currentTime = Math.max(0, msg.value);
          } else if (msg.action === 'volume' && typeof msg.value === 'number') {
            v.volume = Math.min(1, Math.max(0, msg.value));
          } else if (msg.action === 'speed' && typeof msg.value === 'number') {
            v.playbackRate = msg.value;
          }
        }
      },
    });

    hostRef.current = host;
    host.start();

    return () => {
      cancelled = true;
      if (osdBadgeTimerRef.current !== null) window.clearTimeout(osdBadgeTimerRef.current);
      clearCinemaBarTimer();
      host.destroy();
      hostRef.current = null;
    };
  }, [attemptPlayVideo, handleStopCinema, showOsdBadge, clearCinemaBarTimer]);

  // Attach incoming WebRTC MediaStream to fullscreen <video>
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    if (remoteStream) {
      videoEl.removeAttribute('src');
      videoEl.srcObject = remoteStream;
      videoEl.volume = Math.min(1, Math.max(0, playback.volume));
      void attemptPlayVideo(videoEl);
    }
  }, [remoteStream, attemptPlayVideo, playback.volume]);

  // Attach direct URL video when playback.sourceType === 'url'
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || playback.sourceType !== 'url' || !playback.directUrl) return;

    videoEl.srcObject = null;
    videoEl.src = playback.directUrl;
    videoEl.volume = Math.min(1, Math.max(0, playback.volume));
    videoEl.playbackRate = playback.playbackRate || 1;
    void attemptPlayVideo(videoEl);

    const reportFeedback = () => {
      const cur = videoEl.currentTime;
      const dur = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
      const playing = !videoEl.paused;
      setDisplayTime(cur);
      setPlayback((prev) => ({
        ...prev,
        currentTime: cur,
        duration: dur || prev.duration,
        isPlaying: playing,
      }));
      hostRef.current?.send({
        type: 'tv_feedback',
        currentTime: cur,
        duration: dur,
        isPlaying: playing,
      });
    };

    const onError = () => {
      const msg = 'تعذر تشغيل الرابط المباشر على متصفح التلفاز.';
      setPlaybackError(msg);
      hostRef.current?.send({ type: 'tv_feedback', error: msg });
    };

    videoEl.addEventListener('timeupdate', reportFeedback);
    videoEl.addEventListener('loadedmetadata', reportFeedback);
    videoEl.addEventListener('play', reportFeedback);
    videoEl.addEventListener('pause', reportFeedback);
    videoEl.addEventListener('error', onError);

    return () => {
      videoEl.removeEventListener('timeupdate', reportFeedback);
      videoEl.removeEventListener('loadedmetadata', reportFeedback);
      videoEl.removeEventListener('play', reportFeedback);
      videoEl.removeEventListener('pause', reportFeedback);
      videoEl.removeEventListener('error', onError);
    };
  }, [playback.sourceType, playback.directUrl, attemptPlayVideo]);

  // Live 10Hz subtitle & progress clock loop during active cinema playback
  useEffect(() => {
    if (!isCinemaActive) {
      setActiveSubtitle(null);
      return;
    }

    const tickClock = () => {
      let currentSec = 0;
      if (playback.sourceType === 'url' && videoRef.current) {
        currentSec = videoRef.current.currentTime;
      } else {
        const c = clockRef.current;
        const elapsed = c.isPlaying
          ? ((performance.now() - c.syncedAtMs) / 1000) * c.playbackRate
          : 0;
        currentSec = Math.max(0, c.baseTimeSec + elapsed);
      }

      if (cinemaOsdOpen) {
        setDisplayTime(currentSec);
      }

      if (!subSettings.enabled || subtitles.length === 0) {
        setActiveSubtitle(null);
      } else {
        const nextText = findActiveSubtitleText(subtitles, currentSec, subSettings.offsetSec);
        setActiveSubtitle((prev) => (prev === nextText ? prev : nextText));
      }
    };

    tickClock();
    const timer = window.setInterval(tickClock, 100);
    return () => window.clearInterval(timer);
  }, [
    isCinemaActive,
    cinemaOsdOpen,
    playback.sourceType,
    subtitles,
    subSettings.enabled,
    subSettings.offsetSec,
  ]);

  // Resolve active Focus Trap layer & scope for Spatial TV Navigation
  let activeScopeKey = 'waiting';
  let activeScopeRef = waitingScopeRef;
  let spatialActive = true;

  if (isCinemaActive) {
    if (exitModalOpen) {
      activeScopeKey = 'exit-modal';
      activeScopeRef = exitModalScopeRef;
      spatialActive = true;
    } else if (playbackError) {
      activeScopeKey = 'playback-error';
      activeScopeRef = errorScopeRef;
      spatialActive = true;
    } else if (needsUserActivation && playback.sourceType !== 'youtube') {
      activeScopeKey = 'autoplay-ok';
      activeScopeRef = autoplayScopeRef;
      spatialActive = true;
    } else if (cinemaOsdOpen) {
      activeScopeKey = 'cinema-osd';
      activeScopeRef = cinemaOsdScopeRef;
      spatialActive = true;
    } else {
      activeScopeKey = 'cinema-pure';
      activeScopeRef = cinemaOsdScopeRef;
      spatialActive = false;
    }
  }

  // Mute TV UI synthesized clicks while movie plays cleanly without OSD/modal open
  const soundMuted = isCinemaActive && !cinemaOsdOpen && !exitModalOpen && !needsUserActivation;

  const handleNavActivity = useCallback(() => {
    if (cinemaOsdOpen && !exitModalOpen) {
      armCinemaBarAutoHide();
    }
  }, [cinemaOsdOpen, exitModalOpen, armCinemaBarAutoHide]);

  const { focusedElement, ringVersion } = useTvNavigation({
    enabled: true,
    scopeRef: activeScopeRef,
    scopeKey: activeScopeKey,
    spatialActive,
    soundMuted,
    onActivity: handleNavActivity,
    onPureOk: sendTogglePlay,
    onPureArrowRight: () => sendSeekDelta(10),
    onPureArrowLeft: () => sendSeekDelta(-10),
    onPureArrowUpDown: openCinemaOsd,
    onMediaPlayPause: sendTogglePlay,
    onMediaFastForward: () => sendSeekDelta(10),
    onMediaRewind: () => sendSeekDelta(-10),
    onBack: handleBackAction,
  });

  const pairUrl =
    typeof window !== 'undefined'
      ? buildPairUrl(window.location.origin, window.location.pathname, pairingCode)
      : `?pair=${pairingCode}`;

  const renderOsdIcon = (kind: OsdEvent['kind']) => {
    switch (kind) {
      case 'play':
        return <Play className="h-5 w-5 text-[#7AB8FF]" aria-hidden="true" />;
      case 'pause':
        return <Pause className="h-5 w-5 text-[#7AB8FF]" aria-hidden="true" />;
      case 'seek_fwd':
        return <FastForward className="h-5 w-5 text-[#7AB8FF]" aria-hidden="true" />;
      case 'seek_bwd':
        return <Rewind className="h-5 w-5 text-[#7AB8FF]" aria-hidden="true" />;
      case 'volume':
        return <Volume2 className="h-5 w-5 text-[#7AB8FF]" aria-hidden="true" />;
      case 'speed':
        return <Gauge className="h-5 w-5 text-[#7AB8FF]" aria-hidden="true" />;
      case 'subtitle':
        return <Captions className="h-5 w-5 text-[#7AB8FF]" aria-hidden="true" />;
      default:
        return <Smartphone className="h-5 w-5 text-[#7AB8FF]" aria-hidden="true" />;
    }
  };

  const progressRatio =
    playback.duration > 0 ? Math.min(1, Math.max(0, displayTime / playback.duration)) : 0;

  // === CINEMA PLAYBACK STATE (Zero-Chrome Fullscreen + TV Cinema OSD + Back Guard) ===
  if (isCinemaActive) {
    return (
      <div
        data-state="tv-playing"
        onMouseMove={() => {
          if (!exitModalOpen && !needsUserActivation && !playbackError) {
            openCinemaOsd();
          }
        }}
        className="fixed inset-0 h-screen w-screen overflow-hidden bg-black select-none"
      >
        <TvFocusRing
          target={focusedElement}
          visible={spatialActive && Boolean(focusedElement)}
          version={ringVersion}
        />

        {playback.sourceType === 'youtube' && playback.youtubeId ? (
          <iframe
            title={playback.title || 'YouTube'}
            src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(
              playback.youtubeId
            )}?autoplay=1&rel=0&modestbranding=1`}
            allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
            allowFullScreen
            className="fixed inset-0 h-screen w-screen border-0 bg-black"
          />
        ) : (
          <video
            ref={videoRef}
            playsInline
            autoPlay
            className="fixed inset-0 h-screen w-screen bg-black object-contain"
          />
        )}

        {/* TV Browser Autoplay Policy Solution (OK Remote Button) */}
        {needsUserActivation && playback.sourceType !== 'youtube' && (
          <div
            ref={autoplayScopeRef}
            className="tv-safe-area fixed inset-0 z-40 flex items-center justify-center bg-black/85"
          >
            <button
              type="button"
              data-tv-focusable="true"
              data-tv-autofocus="true"
              onClick={() => void handleActivateAudioAndFullscreen()}
              className="flex min-h-[72px] flex-col items-center gap-3 rounded-3xl border border-white/15 bg-[#0B0E16] px-10 py-7 text-center text-[#F5F5F7]"
            >
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#F5F5F7] text-[#040508]">
                <Volume2 className="h-7 w-7" aria-hidden="true" />
              </span>
              <span className="text-xl font-bold sm:text-2xl">
                اضغط OK لبدء الصوت وملء الشاشة
              </span>
              <span className="text-xs text-[#F5F5F7]/60">
                مطلوب مرة واحدة فقط من متصفح التلفاز لتفعيل الصوت
              </span>
            </button>
          </div>
        )}

        {/* Direct URL Error notice */}
        {playbackError && (
          <div
            ref={errorScopeRef}
            className="tv-safe-area fixed inset-0 z-40 flex items-center justify-center bg-black/85"
          >
            <div className="max-w-md rounded-3xl border border-white/10 bg-[#0B0E16] p-7 text-center">
              <p className="text-base font-semibold text-[#F5F5F7]">{playbackError}</p>
              <button
                type="button"
                data-tv-focusable="true"
                data-tv-autofocus="true"
                onClick={() => handleStopCinema(true)}
                className="mt-6 min-h-[48px] rounded-2xl bg-[#F5F5F7] px-7 text-sm font-bold text-[#040508]"
              >
                العودة لشاشة الكود
              </button>
            </div>
          </div>
        )}

        {/* Live Cinematic Arabic Subtitle Layer (lifts smoothly above TV OSD + overscan safe-area) */}
        {subSettings.enabled && activeSubtitle && (
          <div
            aria-live="off"
            data-testid="tv-subtitle-layer"
            className="pointer-events-none fixed inset-x-[4.5vw] z-20 flex justify-center transition-transform duration-200"
            style={{
              bottom: '6vh',
              transform: cinemaOsdOpen ? 'translate3d(0, -144px, 0)' : 'translate3d(0, 0, 0)',
            }}
          >
            <div
              className={`cinema-subtitle-text max-w-4xl whitespace-pre-line rounded-xl bg-black/[0.58] px-5 py-2.5 text-center font-bold leading-snug text-[#F5F5F7] ${
                SUBTITLE_SIZE_CLASSES[subSettings.fontSize]
              }`}
            >
              {activeSubtitle}
            </div>
          </div>
        )}

        {/* Calm 2-Second Transient OSD Badge (Play / Pause / +10s / -10s / Subtitle / Volume / Speed) */}
        <div
          aria-live="polite"
          data-testid="tv-transient-osd"
          className="pointer-events-none fixed top-[5vh] left-1/2 z-30 will-change-transform"
          style={{
            transform: osdBadgeVisible
              ? 'translate3d(-50%, 0, 0) scale(1)'
              : 'translate3d(-50%, -8px, 0) scale(0.96)',
            opacity: osdBadgeVisible && osdBadge ? 1 : 0,
            transition: 'opacity 220ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          {osdBadge && (
            <div className="flex items-center gap-3 rounded-2xl border border-white/10 bg-[#0B0E16] px-5 py-3 text-[#F5F5F7]">
              {renderOsdIcon(osdBadge.kind)}
              <span className="text-base font-semibold whitespace-nowrap">{osdBadge.label}</span>
              {osdBadge.detail && (
                <span
                  dir="ltr"
                  className="font-mono-num text-sm font-medium text-[#7AB8FF] tabular-nums whitespace-nowrap"
                >
                  {osdBadge.detail}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Interactive TV Cinema Bottom Control Bar (100% Opaque #0B0E16, auto-hides after 4s) */}
        {cinemaOsdOpen && !exitModalOpen && !needsUserActivation && !playbackError && (
          <div
            ref={cinemaOsdScopeRef}
            data-testid="tv-cinema-osd"
            className="fixed inset-x-0 bottom-0 z-30 px-[4.5vw] pb-[4vh]"
          >
            <div className="mx-auto w-full max-w-5xl rounded-3xl border border-white/10 bg-[#0B0E16] p-5 sm:p-6">
              {/* Title + Time + Progress Rail */}
              <div className="flex items-center justify-between gap-4">
                <p
                  dir="ltr"
                  className="max-w-[65%] truncate text-left text-sm font-semibold text-[#F5F5F7] sm:text-base"
                >
                  {playback.title || 'بثّ الدار'}
                </p>
                <div
                  dir="ltr"
                  className="flex items-center gap-2 font-mono-num text-xs font-medium text-[#F5F5F7]/75 tabular-nums sm:text-sm"
                >
                  <span>{formatTime(displayTime)}</span>
                  <span className="text-[#F5F5F7]/30">/</span>
                  <span className="text-[#F5F5F7]/50">{formatTime(playback.duration)}</span>
                </div>
              </div>

              <div
                dir="ltr"
                aria-hidden="true"
                className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/12"
              >
                <div
                  className="h-full w-full origin-left rounded-full bg-[#7AB8FF] will-change-transform"
                  style={{ transform: `scaleX(${progressRatio})` }}
                />
              </div>

              {/* Single Horizontal Row of 6 D-Pad Navigable Buttons */}
              <div className="mt-5 flex flex-wrap items-center justify-center gap-3 sm:flex-nowrap sm:justify-between">
                <button
                  type="button"
                  data-tv-focusable="true"
                  data-tv-autofocus="true"
                  onClick={sendTogglePlay}
                  className="flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#0E111A] px-4 text-sm font-semibold text-[#F5F5F7] whitespace-nowrap"
                >
                  {playback.isPlaying ? (
                    <>
                      <Pause className="h-4 w-4 text-[#7AB8FF]" aria-hidden="true" />
                      <span>إيقاف</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4 text-[#7AB8FF]" aria-hidden="true" />
                      <span>تشغيل</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => sendSeekDelta(-10)}
                  className="flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#0E111A] px-4 text-sm font-semibold text-[#F5F5F7] whitespace-nowrap"
                >
                  <RotateCcw className="h-4 w-4 text-[#F5F5F7]/80" aria-hidden="true" />
                  <span className="tabular-nums">-10 ث</span>
                </button>

                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => sendSeekDelta(10)}
                  className="flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#0E111A] px-4 text-sm font-semibold text-[#F5F5F7] whitespace-nowrap"
                >
                  <RotateCw className="h-4 w-4 text-[#F5F5F7]/80" aria-hidden="true" />
                  <span className="tabular-nums">+10 ث</span>
                </button>

                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={sendToggleSubtitles}
                  className="flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#0E111A] px-4 text-sm font-semibold text-[#F5F5F7] whitespace-nowrap"
                >
                  <Captions
                    className={`h-4 w-4 ${
                      subSettings.enabled ? 'text-[#7AB8FF]' : 'text-[#F5F5F7]/40'
                    }`}
                    aria-hidden="true"
                  />
                  <span>{subSettings.enabled ? 'الترجمة: مفعّلة' : 'الترجمة: مخفية'}</span>
                </button>

                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => void toggleFullscreen()}
                  className="flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#0E111A] px-4 text-sm font-semibold text-[#F5F5F7] whitespace-nowrap"
                >
                  {isFullscreen ? (
                    <Minimize2 className="h-4 w-4 text-[#F5F5F7]/80" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="h-4 w-4 text-[#F5F5F7]/80" aria-hidden="true" />
                  )}
                  <span>ملء الشاشة</span>
                </button>

                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => handleStopCinema(true)}
                  className="flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#0E111A] px-4 text-sm font-semibold text-rose-300 whitespace-nowrap"
                >
                  <Square className="h-4 w-4" aria-hidden="true" />
                  <span>إنهاء البث</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Back-Button Cinema Exit Confirmation Modal (100% Opaque #0B0E16 + Focus Trap) */}
        {exitModalOpen && (
          <div
            ref={exitModalScopeRef}
            role="dialog"
            aria-modal="true"
            aria-label="تأكيد إنهاء البث"
            data-testid="tv-exit-modal"
            className="tv-safe-area fixed inset-0 z-50 flex items-center justify-center bg-black/82"
          >
            <div className="w-full max-w-lg rounded-3xl border border-white/12 bg-[#0B0E16] p-8 text-center">
              <h2 className="text-2xl font-bold text-[#F5F5F7]">هل تريد إنهاء البث؟</h2>
              <p className="mt-2.5 text-sm text-[#F5F5F7]/65">
                سيتم إيقاف العرض الحالي والعودة إلى شاشة كود الربط على التلفاز.
              </p>

              <div className="mt-8 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <button
                  type="button"
                  data-tv-focusable="true"
                  data-tv-autofocus="true"
                  onClick={() => setExitModalOpen(false)}
                  className="flex min-h-[54px] items-center justify-center rounded-2xl bg-[#F5F5F7] px-5 text-sm font-bold text-[#040508] whitespace-nowrap"
                >
                  متابعة المشاهدة
                </button>

                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => handleStopCinema(true)}
                  className="flex min-h-[54px] items-center justify-center rounded-2xl border border-white/12 bg-[#0E111A] px-5 text-sm font-bold text-[#F5F5F7] whitespace-nowrap"
                >
                  إنهاء البث والعودة للكود
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // === TV WAITING STATE (3-Meter Obsidian Cinema + Overscan Safe-Area + D-Pad Row) ===
  const effectiveSignaling: TvSignalingStatus = phoneConnected ? 'phone-connected' : signalingStatus;

  return (
    <main
      ref={waitingScopeRef}
      data-state="tv-waiting"
      data-signaling={effectiveSignaling}
      className="tv-safe-area relative flex min-h-screen w-full flex-col justify-between overflow-hidden bg-[#030407]"
    >
      <TvFocusRing
        target={focusedElement}
        visible={spatialActive && Boolean(focusedElement)}
        version={ringVersion}
      />

      {/* Ultra-soft ambient breathing aura (compositor-only transform & opacity) */}
      <div
        aria-hidden="true"
        className="tv-aura-breathe pointer-events-none fixed top-1/2 left-1/2 h-[820px] w-[820px] rounded-full"
        style={{
          background:
            'radial-gradient(circle, rgba(122, 184, 255, 0.22) 0%, rgba(122, 184, 255, 0.06) 42%, rgba(3, 4, 7, 0) 72%)',
        }}
      />

      {/* Minimal TV Header */}
      <header className="relative z-10 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="text-xl font-bold tracking-tight text-[#F5F5F7]">بثّ الدار</span>
          <span className="text-xs text-[#F5F5F7]/40" aria-hidden="true">
            ·
          </span>
          <span className="text-sm font-medium text-[#F5F5F7]/55">شاشة التلفاز</span>
        </div>

        <span className="text-xs text-[#F5F5F7]/40">
          تنقّل بأسهم الريموت واضغط OK
        </span>
      </header>

      {/* Main 3-meter Pairing Stage + Cohesive Horizontal D-Pad Row */}
      <section className="relative z-10 mx-auto my-auto flex w-full max-w-5xl flex-col items-center justify-center py-6">
        <div className="grid w-full grid-cols-1 items-center gap-10 rounded-3xl border border-white/8 bg-[#0E111A] p-8 sm:p-11 lg:grid-cols-12 lg:gap-12">
          {/* Code Column */}
          <div className="flex flex-col items-center text-center lg:col-span-7 lg:items-start lg:text-right">
            <p className="text-sm font-medium text-[#7AB8FF] sm:text-base">
              كود الربط الفوري
            </p>

            <div className="mt-5 flex items-center justify-center lg:justify-start">
              <OdometerText
                value={pairingCode}
                spaced
                staggerMs={55}
                ariaLabel={`كود الربط ${pairingCode.split('').join(' ')}`}
                className="text-6xl font-bold tracking-widest text-[#F5F5F7] sm:text-7xl lg:text-[88px]"
              />
            </div>

            <p className="mt-6 max-w-md text-base leading-relaxed text-[#F5F5F7]/65 sm:text-lg">
              افتح «بثّ الدار» على جوالك وأدخل هذا الكود، أو وجّه كاميرا الجوال نحو الرمز المقابل للربط المباشر.
            </p>

            {/* Honest Live Signaling Status Line */}
            <div className="mt-8 flex flex-col items-center gap-2 lg:items-start">
              <div
                data-testid="tv-signaling-status"
                data-signaling-status={effectiveSignaling}
                data-error-code={signalingErrorCode ?? ''}
                className="flex items-center gap-3 text-sm font-medium sm:text-base"
              >
                {effectiveSignaling === 'connecting' && (
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-amber-400"
                  />
                )}
                {(effectiveSignaling === 'ready' || effectiveSignaling === 'phone-connected') && (
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400"
                  />
                )}
                {effectiveSignaling === 'error' && (
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 shrink-0 rounded-full bg-rose-400"
                  />
                )}

                <span
                  data-testid="tv-status-line"
                  className={
                    effectiveSignaling === 'error'
                      ? 'text-rose-300'
                      : effectiveSignaling === 'connecting'
                      ? 'text-amber-200/90'
                      : 'text-[#F5F5F7]/85'
                  }
                >
                  {effectiveSignaling === 'phone-connected'
                    ? 'متصل بجوالك — اختر فيلماً من الجوال لبدء العرض'
                    : effectiveSignaling === 'ready'
                    ? 'متصل بالخادم · جاهز لاستقبال جوالك'
                    : statusText}
                </span>
              </div>

              {effectiveSignaling === 'error' && (
                <p className="text-xs text-[#F5F5F7]/50">
                  إعادة محاولة تلقائية كل 4 ثوانٍ، أو اضغط «إعادة الاتصال» بالريموت.
                </p>
              )}
            </div>
          </div>

          {/* QR Code Column */}
          <div className="flex flex-col items-center justify-center lg:col-span-5 lg:border-r lg:border-white/8 lg:pr-10">
            <div className="rounded-2xl bg-[#F5F5F7] p-2">
              <QrCodeSvg value={pairUrl} size={212} />
            </div>
            <p className="mt-4 text-center text-sm font-medium text-[#F5F5F7]/65">
              امسح الرمز بكاميرا جوالك
            </p>
            <p
              dir="ltr"
              className="mt-1 max-w-[240px] truncate font-mono-num text-xs text-[#F5F5F7]/35"
            >
              ?pair={pairingCode}
            </p>
          </div>
        </div>

        {/* Single Horizontal D-Pad Action Row Below Pairing Card */}
        <div
          aria-label="خيارات شاشة التلفاز"
          className="mt-7 flex w-full max-w-4xl flex-wrap items-center justify-center gap-4 sm:flex-nowrap"
        >
          {effectiveSignaling === 'error' && (
            <button
              type="button"
              data-tv-focusable="true"
              data-tv-autofocus="true"
              data-testid="tv-reconnect-btn"
              onClick={() => hostRef.current?.reconnectNow()}
              className="flex min-h-[54px] flex-1 items-center justify-center gap-2.5 rounded-2xl bg-[#F5F5F7] px-6 text-sm font-bold text-[#040508] whitespace-nowrap"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>إعادة الاتصال</span>
            </button>
          )}

          <button
            type="button"
            data-tv-focusable="true"
            data-tv-autofocus={effectiveSignaling !== 'error' ? 'true' : undefined}
            onClick={() => void toggleFullscreen()}
            className="flex min-h-[54px] flex-1 items-center justify-center gap-2.5 rounded-2xl border border-white/10 bg-[#0E111A] px-6 text-sm font-semibold text-[#F5F5F7] whitespace-nowrap"
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4 text-[#7AB8FF]" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-4 w-4 text-[#7AB8FF]" aria-hidden="true" />
            )}
            <span>{isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة'}</span>
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => hostRef.current?.regenerateCode()}
            className="flex min-h-[54px] flex-1 items-center justify-center gap-2.5 rounded-2xl border border-white/10 bg-[#0E111A] px-6 text-sm font-semibold text-[#F5F5F7] whitespace-nowrap"
          >
            <RefreshCw className="h-4 w-4 text-[#7AB8FF]" aria-hidden="true" />
            <span>تجديد الكود</span>
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            onClick={onSwitchToPhone}
            className="flex min-h-[54px] flex-1 items-center justify-center gap-2.5 rounded-2xl border border-white/10 bg-[#0E111A] px-6 text-sm font-semibold text-[#F5F5F7] whitespace-nowrap"
          >
            <Smartphone className="h-4 w-4 text-[#F5F5F7]/75" aria-hidden="true" />
            <span>تبديل لوضع الجوال</span>
          </button>
        </div>
      </section>

      {/* Quiet footer tip for Android TV Bro */}
      <footer className="relative z-10 text-center text-xs text-[#F5F5F7]/40">
        نصيحة لمتصفح TV Bro: أضف الرابط مع{' '}
        <span dir="ltr" className="font-mono-num text-[#F5F5F7]/60">
          ?mode=tv
        </span>{' '}
        إلى المفضلة لفتح شاشة التلفاز مباشرة.
      </footer>
    </main>
  );
}
