import { LiveReconnect } from './liveReconnect';
import {
  cleanSubtitleText,
  formatLanguageLabel,
  normalizeLangCode,
  type LoadOptions,
  type MediaTrack,
  type PlayerCallbacks,
  type PlayerEngine,
} from './types';

interface AvPlayTrackInfo {
  type: 'VIDEO' | 'AUDIO' | 'TEXT';
  index: number;
  extra_info: string;
}

interface SamsungAvPlayApi {
  open(url: string): void;
  close(): void;
  prepareAsync(onSuccess: () => void, onError: (err: unknown) => void): void;
  play(): void;
  pause(): void;
  stop(): void;
  getState(): string;
  getCurrentTime(): number;
  getDuration(): number;
  seekTo(ms: number, onSuccess?: () => void, onError?: (err: unknown) => void): void;
  setDisplayRect(x: number, y: number, w: number, h: number): void;
  setDisplayMethod(method: string): void;
  setListener(listener: Record<string, (...args: unknown[]) => void>): void;
  setBufferingParam(option: string, unit: string, amount: number): void;
  setStreamingProperty?(prop: string, value: string): void;
  setSilentSubtitle(silent: boolean): void;
  setSubtitlePosition?(ms: number): void;
  getTotalTrackInfo(): AvPlayTrackInfo[];
  getCurrentStreamInfo(): AvPlayTrackInfo[];
  setSelectTrack(type: 'AUDIO' | 'TEXT', index: number): void;
  suspend(): void;
  restore(url?: string, resumeTime?: number, prepare?: boolean): void;
}

function getAvPlay(): SamsungAvPlayApi | null {
  const w = window as unknown as { webapis?: { avplay?: SamsungAvPlayApi } };
  return w.webapis?.avplay || null;
}

function parseExtraInfo(raw: string): Record<string, string> {
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

/**
 * Native Samsung Tizen Hardware Player Engine (QE55S90DAEXTK / Tizen 8.0)
 * Uses Samsung webapis.avplay for zero-copy 4K HDR decoding, native .ts/.mkv/.m3u8 support,
 * hardware audio track switching (dubbing), and subtitle extraction into our styled OLED overlay.
 */
export class TizenAvPlayEngine implements PlayerEngine {
  readonly engineType = 'avplay' as const;
  private callbacks: PlayerCallbacks;
  private currentOptions: LoadOptions | null = null;
  private audioTracks: MediaTrack[] = [];
  private subtitleTracks: MediaTrack[] = [];
  private activeAudioIndex: number | null = null;
  private activeSubtitleIndex: number | null = null;
  private durationSec = 0;
  private currentSec = 0;
  private subtitleClearTimer: ReturnType<typeof setTimeout> | null = null;
  private triedFallback = false;
  private destroyed = false;
  private syncOffsetMs = 0;
  private aspectRatio: NonNullable<LoadOptions['aspectRatio']> = 'contain';
  private openId = 0;
  private reconnect = new LiveReconnect((url, options) => void this.openUrl(url, options));

  constructor(callbacks: PlayerCallbacks) {
    this.callbacks = callbacks;
  }

  async load(options: LoadOptions): Promise<void> {
    this.currentOptions = options;
    this.triedFallback = false;
    this.aspectRatio = options.aspectRatio || 'contain';
    this.reconnect.reset(options);
    await this.openUrl(options.url, options);
  }

  /** Live: schedules a reconnect. VOD: tries the fallback URL once. */
  private tryRecover(options: LoadOptions): boolean {
    if (options.isLive) {
      this.openId++;
      if (!this.reconnect.schedule()) return false;
      this.closePlayer();
      this.clearSubtitleTimer();
      this.callbacks.onSubtitleCue('');
      this.callbacks.onStateChange('buffering');
      return true;
    }
    if (this.triedFallback || !options.fallbackUrl) return false;
    this.triedFallback = true;
    void this.openUrl(options.fallbackUrl, options);
    return true;
  }

  private closePlayer(): void {
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      const state = avplay.getState();
      if (state && state !== 'NONE' && state !== 'IDLE') {
        avplay.stop();
      }
      avplay.close();
    } catch {
      // Ignore cleanup errors on cold start
    }
  }

  private async openUrl(url: string, options: LoadOptions): Promise<void> {
    const avplay = getAvPlay();
    if (!avplay) {
      this.callbacks.onError('Samsung AVPlay API bu cihazda bulunamadı.');
      return;
    }

    // AVPlay is a singleton: late callbacks from an earlier open must be ignored
    const openId = ++this.openId;
    const isStale = () => this.destroyed || openId !== this.openId;

    this.clearSubtitleTimer();
    this.callbacks.onSubtitleCue('');
    this.callbacks.onStateChange('loading');
    this.closePlayer();

    try {
      avplay.open(url);
      // Tizen TV logical video plane is 1920x1080 even on 4K S90D OLED panels (scales natively to 4K HDR)
      avplay.setDisplayRect(0, 0, 1920, 1080);
      this.setAspectRatio(this.aspectRatio);

      // Tune buffer for low-latency Live TV vs smooth 4K VOD
      try {
        if (options.isLive && options.lowLatencyLive !== false) {
          avplay.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', 1.5);
          avplay.setBufferingParam('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', 2);
        } else {
          avplay.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', 3);
          avplay.setBufferingParam('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', 5);
        }
      } catch {
        // Older/newer firmware may ignore custom buffer hints
      }

      // Enable adaptive bitrate & 4K UHD hints if supported
      try {
        avplay.setStreamingProperty?.('ADAPTIVE_INFO', 'FIXED_MAX_RESOLUTION=3840x2160');
      } catch {
        // Optional property
      }

      avplay.setListener({
        onbufferingstart: () => {
          if (isStale()) return;
          this.reconnect.interrupted();
          this.callbacks.onStateChange('buffering');
        },
        onbufferingprogress: (percent: unknown) => {
          if (!isStale()) this.callbacks.onBufferingProgress(Number(percent) || 0);
        },
        onbufferingcomplete: () => {
          if (isStale()) return;
          this.reconnect.playing();
          this.callbacks.onBufferingProgress(100);
          this.callbacks.onStateChange('playing');
        },
        oncurrentplaytime: (currentTimeMs: unknown) => {
          if (isStale()) return;
          this.reconnect.playing();
          const sec = Math.max(0, Number(currentTimeMs) / 1000);
          this.currentSec = sec;
          if (!this.durationSec) {
            try {
              const dur = avplay.getDuration();
              if (dur > 0) this.durationSec = dur / 1000;
            } catch {
              // Live streams report 0
            }
          }
          this.callbacks.onTimeUpdate(sec, options.isLive ? 0 : this.durationSec);
        },
        onstreamcompleted: () => {
          if (isStale()) return;
          if (options.isLive) {
            // A live stream only completes when the connection drops
            if (this.tryRecover(options)) return;
            this.callbacks.onStateChange('error');
            this.callbacks.onError('AVPlay yayın hatası: yayın bağlantısı kesildi');
          } else {
            this.callbacks.onStateChange('ended');
            this.callbacks.onEnded();
          }
        },
        onsubtitlechange: (durationMs: unknown, text: unknown) => {
          if (isStale()) return;
          if (this.activeSubtitleIndex === null) return;
          const cleaned = cleanSubtitleText(String(text || ''));
          this.callbacks.onSubtitleCue(cleaned);
          this.clearSubtitleTimer();
          const dur = Number(durationMs);
          if (cleaned && dur > 0 && dur < 30000) {
            this.subtitleClearTimer = setTimeout(() => {
              this.callbacks.onSubtitleCue('');
            }, dur);
          }
        },
        onerror: (eventType: unknown) => {
          if (isStale() || this.tryRecover(options)) return;
          this.callbacks.onStateChange('error');
          this.callbacks.onError(`AVPlay yayın hatası: ${String(eventType)}`);
        },
      });

      avplay.prepareAsync(
        () => {
          if (isStale()) return;
          try {
            const rawDur = avplay.getDuration();
            this.durationSec = options.isLive || rawDur <= 0 ? 0 : rawDur / 1000;
          } catch {
            this.durationSec = 0;
          }

          if (!options.isLive && options.startPositionSec && options.startPositionSec > 5) {
            try {
              avplay.seekTo(Math.floor(options.startPositionSec * 1000));
            } catch {
              // Ignore seek errors before play
            }
          }

          avplay.play();
          this.reconnect.playing();
          this.callbacks.onStateChange('playing');
          // Track selection is only reliable once AVPlay is in the PLAYING state
          this.discoverTracks(options);
          if (this.syncOffsetMs) this.applySubtitleSyncOffset();
        },
        (err) => {
          if (isStale() || this.tryRecover(options)) return;
          this.callbacks.onStateChange('error');
          this.callbacks.onError(`Yayın hazırlanamadı: ${String(err)}`);
        }
      );
    } catch (err) {
      if (isStale() || (options.isLive && this.tryRecover(options))) return;
      this.callbacks.onStateChange('error');
      this.callbacks.onError(`AVPlay başlatma hatası: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private discoverTracks(options: LoadOptions): void {
    const avplay = getAvPlay();
    if (!avplay) return;

    try {
      const total = avplay.getTotalTrackInfo() || [];
      const current = avplay.getCurrentStreamInfo() || [];
      const currentByType = new Map<string, number>();
      let resolution: string | undefined;
      let videoCodec: string | undefined;

      for (const cur of current) {
        currentByType.set(cur.type, cur.index);
        if (cur.type === 'VIDEO') {
          const info = parseExtraInfo(cur.extra_info);
          if (info.Width && info.Height) {
            resolution = `${info.Width}x${info.Height}`;
          }
          videoCodec = info.fourCC || info.codec;
        }
      }

      this.audioTracks = total
        .filter((t) => t.type === 'AUDIO')
        .map((t, idx) => {
          const info = parseExtraInfo(t.extra_info);
          const lang = normalizeLangCode(info.language || info.track_lang);
          const channels = info.channels ? `${info.channels}ch` : undefined;
          const codec = info.codec || info.fourCC;
          const label = formatLanguageLabel(lang, info.name || info.title);
          const active = currentByType.get('AUDIO') === t.index || (idx === 0 && !currentByType.has('AUDIO'));
          return {
            id: `audio-${t.index}`,
            index: t.index,
            label: channels ? `${label} • ${channels}` : label,
            language: lang,
            codec,
            channels,
            active,
          };
        });

      this.subtitleTracks = total
        .filter((t) => t.type === 'TEXT')
        .map((t) => {
          const info = parseExtraInfo(t.extra_info);
          const lang = normalizeLangCode(info.track_lang || info.language);
          const label = formatLanguageLabel(lang, info.name || info.subtitle_type);
          return {
            id: `text-${t.index}`,
            index: t.index,
            label,
            language: lang,
            active: currentByType.get('TEXT') === t.index,
          };
        });

      // Apply preferred audio language automatically (e.g., Turkish dubbing)
      if (options.preferredAudioLang && options.preferredAudioLang !== 'orig') {
        const match = this.audioTracks.find((t) => t.language === options.preferredAudioLang);
        if (match && !match.active) {
          this.selectAudioTrack(match.index);
        }
      }

      // Apply preferred subtitle language automatically
      if (options.preferredSubtitleLang === 'off') {
        this.selectSubtitleTrack(null);
      } else if (options.preferredSubtitleLang) {
        const match = this.subtitleTracks.find((t) => t.language === options.preferredSubtitleLang);
        if (match) {
          this.selectSubtitleTrack(match.index);
        }
      }

      this.activeAudioIndex = this.audioTracks.find((t) => t.active)?.index ?? null;
      this.activeSubtitleIndex = this.subtitleTracks.find((t) => t.active)?.index ?? null;

      this.callbacks.onTracksUpdate([...this.audioTracks], [...this.subtitleTracks]);
      this.callbacks.onStatsUpdate({
        engine: 'Samsung AVPlay (Donanım)',
        resolution,
        codec: videoCodec,
        isLive: options.isLive,
      });
    } catch {
      this.callbacks.onTracksUpdate([], []);
    }
  }

  play(): void {
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      avplay.play();
      this.callbacks.onStateChange('playing');
    } catch {
      // Ignore invalid state transitions
    }
  }

  pause(): void {
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      avplay.pause();
      this.reconnect.interrupted();
      this.callbacks.onStateChange('paused');
    } catch {
      // Ignore
    }
  }

  togglePlayPause(): void {
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      const state = avplay.getState();
      if (state === 'PLAYING') {
        this.pause();
      } else {
        this.play();
      }
    } catch {
      // Ignore
    }
  }

  seekTo(seconds: number): void {
    const avplay = getAvPlay();
    if (!avplay || this.currentOptions?.isLive) return;
    const target = Math.max(0, Math.min(seconds, this.durationSec || seconds));
    try {
      avplay.seekTo(Math.floor(target * 1000));
      this.currentSec = target;
      this.callbacks.onTimeUpdate(target, this.durationSec);
    } catch {
      // Ignore
    }
  }

  seekBy(deltaSeconds: number): void {
    this.seekTo(this.currentSec + deltaSeconds);
  }

  selectAudioTrack(index: number): void {
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      avplay.setSelectTrack('AUDIO', index);
      this.activeAudioIndex = index;
      this.audioTracks = this.audioTracks.map((t) => ({ ...t, active: t.index === index }));
      this.callbacks.onTracksUpdate([...this.audioTracks], [...this.subtitleTracks]);
    } catch {
      // Track switch unsupported in current state
    }
  }

  selectSubtitleTrack(index: number | null): void {
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      if (index === null) {
        avplay.setSilentSubtitle(true);
        this.activeSubtitleIndex = null;
        this.callbacks.onSubtitleCue('');
      } else {
        avplay.setSilentSubtitle(false);
        avplay.setSelectTrack('TEXT', index);
        this.activeSubtitleIndex = index;
      }
      this.subtitleTracks = this.subtitleTracks.map((t) => ({
        ...t,
        active: index !== null && t.index === index,
      }));
      this.callbacks.onTracksUpdate([...this.audioTracks], [...this.subtitleTracks]);
    } catch {
      // Ignore
    }
  }

  setSubtitleSyncOffset(offsetMs: number): void {
    this.syncOffsetMs = offsetMs;
    this.applySubtitleSyncOffset();
  }

  private applySubtitleSyncOffset(): void {
    const avplay = getAvPlay();
    if (!avplay?.setSubtitlePosition) return;
    try {
      avplay.setSubtitlePosition(this.syncOffsetMs);
    } catch {
      // Optional on some firmware
    }
  }

  setAspectRatio(mode: 'contain' | 'cover' | 'stretch'): void {
    this.aspectRatio = mode;
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      const method =
        mode === 'contain'
          ? 'PLAYER_DISPLAY_MODE_LETTER_BOX'
          : 'PLAYER_DISPLAY_MODE_FULL_SCREEN';
      avplay.setDisplayMethod(method);
    } catch {
      // Ignore
    }
  }

  suspend(): void {
    this.reconnect.suspend();
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      avplay.suspend();
    } catch {
      // Ignore
    }
  }

  restore(): void {
    if (this.reconnect.restore()) return;
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      avplay.restore();
    } catch {
      // Ignore
    }
  }

  private clearSubtitleTimer(): void {
    if (this.subtitleClearTimer) {
      clearTimeout(this.subtitleClearTimer);
      this.subtitleClearTimer = null;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.reconnect.cancel();
    this.clearSubtitleTimer();
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      avplay.stop();
      avplay.close();
    } catch {
      // Ignore
    }
  }
}
