export type AppMode = 'tv' | 'phone';

export type SubtitleSize = 'sm' | 'md' | 'lg';

export type MediaSourceType = 'none' | 'local' | 'url' | 'youtube';

export interface SubtitleCue {
  id: number;
  startSec: number;
  endSec: number;
  text: string;
}

export interface SubtitleSettings {
  enabled: boolean;
  offsetSec: number;
  fontSize: SubtitleSize;
  filename: string;
}

export interface PlaybackState {
  sourceType: MediaSourceType;
  title: string;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  volume: number;
  directUrl?: string;
  youtubeId?: string;
}

export type OsdKind =
  | 'play'
  | 'pause'
  | 'seek_fwd'
  | 'seek_bwd'
  | 'volume'
  | 'speed'
  | 'subtitle'
  | 'info';

export interface OsdEvent {
  kind: OsdKind;
  label: string;
  detail?: string;
  timestamp: number;
}

export type DirectMediaAction = 'play' | 'pause' | 'seek' | 'volume' | 'speed';

export type TvRemoteAction =
  | 'toggle-play'
  | 'seek-delta'
  | 'toggle-subtitles'
  | 'stop-cast';

export type CastMessage =
  | { type: 'hello'; role: 'phone' | 'tv'; deviceName?: string }
  | { type: 'ack'; role: 'tv' }
  | { type: 'ping'; ts: number }
  | { type: 'pong'; ts: number }
  | { type: 'playback_state'; state: PlaybackState }
  | { type: 'subtitles_load'; cues: SubtitleCue[]; settings: SubtitleSettings }
  | { type: 'subtitle_settings'; settings: SubtitleSettings }
  | { type: 'osd_event'; event: OsdEvent }
  | { type: 'direct_media_cmd'; action: DirectMediaAction; value?: number }
  | { type: 'tv_remote_cmd'; action: TvRemoteAction; value?: number }
  | { type: 'media_stop'; reason?: string }
  | {
      type: 'tv_feedback';
      currentTime?: number;
      duration?: number;
      isPlaying?: boolean;
      error?: string;
    };

export type TvSignalingStatus = 'connecting' | 'ready' | 'phone-connected' | 'error';

export type PeerConnectionStatus =
  | 'idle'
  | 'initializing'
  | 'waiting'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';
