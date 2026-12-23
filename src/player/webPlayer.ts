import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import { resolveNetworkUrl } from '../services/urlParser';
import {
  cleanSubtitleText,
  formatLanguageLabel,
  normalizeLangCode,
  type LoadOptions,
  type MediaTrack,
  type PlayerCallbacks,
  type PlayerEngine,
} from './types';

/**
 * PC Browser Hybrid Player Engine (HLS.js + MPEG-TS.js + HTML5 Video)
 * Mirrors the exact Samsung AVPlay interface so you can develop & test
 * live channels, VOD, multi-audio dubbing, and styled subtitles in Chrome/Edge on Windows.
 */
export class WebHybridPlayerEngine implements PlayerEngine {
  readonly engineType = 'web' as const;
  private video: HTMLVideoElement;
  private callbacks: PlayerCallbacks;
  private hls: Hls | null = null;
  private tsPlayer: mpegts.Player | null = null;
  private currentOptions: LoadOptions | null = null;
  private audioTracks: MediaTrack[] = [];
  private subtitleTracks: MediaTrack[] = [];
  private activeSubtitleIndex: number | null = null;
  private triedFallback = false;
  private destroyed = false;
  private engineLabel: 'HLS.js' | 'MPEG-TS.js' | 'HTML5 Video' = 'HTML5 Video';

  constructor(videoEl: HTMLVideoElement, callbacks: PlayerCallbacks) {
    this.video = videoEl;
    this.callbacks = callbacks;
    this.bindVideoEvents();
  }

  private bindVideoEvents(): void {
    this.video.addEventListener('playing', this.onPlaying);
    this.video.addEventListener('pause', this.onPause);
    this.video.addEventListener('waiting', this.onWaiting);
    this.video.addEventListener('timeupdate', this.onTimeUpdate);
    this.video.addEventListener('ended', this.onEnded);
    this.video.addEventListener('loadedmetadata', this.onLoadedMetadata);
    this.video.addEventListener('error', this.onVideoError);
  }

  private onPlaying = () => {
    if (this.destroyed) return;
    this.callbacks.onStateChange('playing');
    this.emitStats();
  };

  private onPause = () => {
    if (this.destroyed || this.video.ended) return;
    this.callbacks.onStateChange('paused');
  };

  private onWaiting = () => {
    if (this.destroyed) return;
    this.callbacks.onStateChange('buffering');
  };

  private onTimeUpdate = () => {
    if (this.destroyed) return;
    const isLive = this.currentOptions?.isLive ?? false;
    const dur = Number.isFinite(this.video.duration) ? this.video.duration : 0;
    this.callbacks.onTimeUpdate(this.video.currentTime || 0, isLive ? 0 : dur);
    this.syncActiveTextTrackCue();
  };

  private onEnded = () => {
    if (this.destroyed) return;
    this.callbacks.onStateChange('ended');
    this.callbacks.onEnded();
  };

  private onLoadedMetadata = () => {
    if (this.destroyed) return;
    if (
      this.currentOptions &&
      !this.currentOptions.isLive &&
      this.currentOptions.startPositionSec &&
      this.currentOptions.startPositionSec > 5 &&
      this.video.currentTime < 2
    ) {
      try {
        this.video.currentTime = this.currentOptions.startPositionSec;
      } catch {
        // Ignore seek errors
      }
    }
    this.emitStats();
    if (!this.hls) {
      this.refreshNativeTracks();
    }
  };

  private onVideoError = () => {
    if (this.destroyed) return;
    if (this.tryFallback()) return;
    const mediaErr = this.video.error;
    const codeMsg = mediaErr ? `Kod ${mediaErr.code}` : 'Bilinmeyen medya hatası';
    this.callbacks.onStateChange('error');
    this.callbacks.onError(
      `Tarayıcı bu akışı çözemedi (${codeMsg}). Not: MKV/AC3/H265 akışlar PC tarayıcısında sınırlı olabilir, Samsung TV AVPlay donanımında doğrudan çalışır.`
    );
  };

  private tryFallback(): boolean {
    if (!this.triedFallback && this.currentOptions?.fallbackUrl) {
      this.triedFallback = true;
      void this.openSource(this.currentOptions.fallbackUrl, this.currentOptions);
      return true;
    }
    return false;
  }

  async load(options: LoadOptions): Promise<void> {
    this.currentOptions = options;
    this.triedFallback = false;
    await this.openSource(options.url, options);
  }

  private cleanupEngines(): void {
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
    if (this.tsPlayer) {
      try {
        this.tsPlayer.pause();
        this.tsPlayer.unload();
        this.tsPlayer.detachMediaElement();
        this.tsPlayer.destroy();
      } catch {
        // Ignore
      }
      this.tsPlayer = null;
    }
    this.video.removeAttribute('src');
    this.video.load();
    this.audioTracks = [];
    this.subtitleTracks = [];
    this.activeSubtitleIndex = null;
    this.callbacks.onSubtitleCue('');
  }

  private async openSource(rawUrl: string, options: LoadOptions): Promise<void> {
    this.cleanupEngines();
    this.callbacks.onStateChange('loading');
    this.setAspectRatio(options.aspectRatio || 'contain');

    const url = resolveNetworkUrl(rawUrl, options.useDevProxy !== false);
    const low = rawUrl.toLowerCase();
    const isHls = low.includes('.m3u8') || low.includes('m3u8');
    const isMpegTs = low.includes('.ts') && !low.includes('.m3u8');

    if (isHls && Hls.isSupported()) {
      this.engineLabel = 'HLS.js';
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: options.isLive && options.lowLatencyLive !== false,
        backBufferLength: options.isLive ? 20 : 60,
        maxBufferLength: options.isLive ? 15 : 45,
        startPosition: !options.isLive && options.startPositionSec ? options.startPositionSec : -1,
      });
      this.hls = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (this.destroyed) return;
        this.refreshHlsTracks(options);
        void this.video.play().catch(() => {
          this.callbacks.onStateChange('paused');
        });
      });

      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => this.refreshHlsTracks(options));
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => this.refreshHlsTracks(options));
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => this.refreshHlsTracks(options, false));
      hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, () => this.refreshHlsTracks(options, false));
      hls.on(Hls.Events.LEVEL_SWITCHED, () => this.emitStats());

      hls.on(Hls.Events.ERROR, (_, data) => {
        if (this.destroyed) return;
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            if (!this.tryFallback()) {
              hls.startLoad();
            }
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else if (!this.tryFallback()) {
            this.callbacks.onStateChange('error');
            this.callbacks.onError(`HLS oynatma hatası: ${data.details}`);
          }
        }
      });

      hls.loadSource(url);
      hls.attachMedia(this.video);
      return;
    }

    if (isMpegTs && mpegts.isSupported()) {
      this.engineLabel = 'MPEG-TS.js';
      const tsPlayer = mpegts.createPlayer(
        {
          type: 'mpegts',
          isLive: options.isLive,
          url,
        },
        {
          enableWorker: true,
          liveBufferLatencyChasing: options.isLive && options.lowLatencyLive !== false,
          liveBufferLatencyMaxLatency: 3.5,
          liveBufferLatencyMinRemain: 1.0,
          enableStashBuffer: !options.isLive,
        }
      );
      this.tsPlayer = tsPlayer;
      tsPlayer.on(mpegts.Events.ERROR, (errType: string, errDetail: string) => {
        if (this.destroyed) return;
        if (this.tryFallback()) return;
        this.callbacks.onStateChange('error');
        this.callbacks.onError(`MPEG-TS yayın hatası (${errType}: ${errDetail})`);
      });
      tsPlayer.attachMediaElement(this.video);
      tsPlayer.load();
      void this.video.play().catch(() => {
        this.callbacks.onStateChange('paused');
      });
      this.callbacks.onTracksUpdate([], []);
      this.emitStats();
      return;
    }

    this.engineLabel = 'HTML5 Video';
    this.video.src = url;
    this.video.load();
    void this.video.play().catch(() => {
      this.callbacks.onStateChange('paused');
    });
  }

  private refreshHlsTracks(options: LoadOptions, applyPreference = true): void {
    if (!this.hls) return;

    this.audioTracks = this.hls.audioTracks.map((t, idx) => {
      const lang = normalizeLangCode(t.lang);
      return {
        id: `hls-audio-${idx}`,
        index: idx,
        label: formatLanguageLabel(t.lang, t.name),
        language: lang,
        codec: t.audioCodec,
        active: idx === this.hls?.audioTrack,
      };
    });

    this.subtitleTracks = this.hls.subtitleTracks.map((t, idx) => {
      const lang = normalizeLangCode(t.lang);
      return {
        id: `hls-sub-${idx}`,
        index: idx,
        label: formatLanguageLabel(t.lang, t.name),
        language: lang,
        active: idx === this.hls?.subtitleTrack,
      };
    });

    if (applyPreference) {
      if (options.preferredAudioLang && options.preferredAudioLang !== 'orig') {
        const match = this.audioTracks.find((t) => t.language === options.preferredAudioLang);
        if (match && this.hls.audioTrack !== match.index) {
          this.hls.audioTrack = match.index;
          this.audioTracks = this.audioTracks.map((t) => ({ ...t, active: t.index === match.index }));
        }
      }
      if (options.preferredSubtitleLang === 'off') {
        this.hls.subtitleTrack = -1;
        this.activeSubtitleIndex = null;
        this.subtitleTracks = this.subtitleTracks.map((t) => ({ ...t, active: false }));
      } else if (options.preferredSubtitleLang) {
        const match = this.subtitleTracks.find((t) => t.language === options.preferredSubtitleLang);
        if (match) {
          this.selectSubtitleTrack(match.index);
          return;
        }
      }
    }

    // Hide browser native caption rendering so our styled OLED overlay renders the text cleanly
    for (let i = 0; i < this.video.textTracks.length; i++) {
      const tt = this.video.textTracks[i];
      if (tt.mode === 'showing') tt.mode = 'hidden';
    }

    this.callbacks.onTracksUpdate([...this.audioTracks], [...this.subtitleTracks]);
  }

  private refreshNativeTracks(): void {
    const subs: MediaTrack[] = [];
    for (let i = 0; i < this.video.textTracks.length; i++) {
      const tt = this.video.textTracks[i];
      tt.mode = 'disabled';
      subs.push({
        id: `native-sub-${i}`,
        index: i,
        label: formatLanguageLabel(tt.language, tt.label),
        language: normalizeLangCode(tt.language),
        active: false,
      });
    }
    this.subtitleTracks = subs;
    this.callbacks.onTracksUpdate([...this.audioTracks], [...this.subtitleTracks]);
  }

  private syncActiveTextTrackCue(): void {
    if (this.activeSubtitleIndex === null) {
      this.callbacks.onSubtitleCue('');
      return;
    }

    const lines: string[] = [];
    for (let i = 0; i < this.video.textTracks.length; i++) {
      const tt = this.video.textTracks[i];
      if (tt.mode === 'disabled') continue;
      if (tt.mode === 'showing') tt.mode = 'hidden';
      const activeCues = tt.activeCues;
      if (!activeCues) continue;
      for (let c = 0; c < activeCues.length; c++) {
        const cue = activeCues[c] as VTTCue;
        if (cue.text) {
          lines.push(cleanSubtitleText(cue.text));
        }
      }
    }
    this.callbacks.onSubtitleCue(lines.filter(Boolean).join('\n'));
  }

  private emitStats(): void {
    const w = this.video.videoWidth;
    const h = this.video.videoHeight;
    let bitrateKbps: number | undefined;
    if (this.hls && this.hls.currentLevel >= 0) {
      const level = this.hls.levels[this.hls.currentLevel];
      if (level?.bitrate) bitrateKbps = Math.round(level.bitrate / 1000);
    }
    this.callbacks.onStatsUpdate({
      engine: this.engineLabel,
      resolution: w && h ? `${w}x${h}` : undefined,
      bitrateKbps,
      isLive: this.currentOptions?.isLive ?? false,
    });
  }

  play(): void {
    void this.video.play().catch(() => {});
  }

  pause(): void {
    this.video.pause();
  }

  togglePlayPause(): void {
    if (this.video.paused) {
      this.play();
    } else {
      this.pause();
    }
  }

  seekTo(seconds: number): void {
    if (this.currentOptions?.isLive) return;
    const dur = Number.isFinite(this.video.duration) ? this.video.duration : seconds;
    const clamped = Math.max(0, Math.min(seconds, dur));
    try {
      this.video.currentTime = clamped;
    } catch {
      // Ignore
    }
  }

  seekBy(deltaSeconds: number): void {
    this.seekTo((this.video.currentTime || 0) + deltaSeconds);
  }

  selectAudioTrack(index: number): void {
    if (this.hls) {
      this.hls.audioTrack = index;
      this.audioTracks = this.audioTracks.map((t) => ({ ...t, active: t.index === index }));
      this.callbacks.onTracksUpdate([...this.audioTracks], [...this.subtitleTracks]);
    }
  }

  selectSubtitleTrack(index: number | null): void {
    this.activeSubtitleIndex = index;

    if (this.hls) {
      this.hls.subtitleTrack = index === null ? -1 : index;
      this.hls.subtitleDisplay = false;
    }

    for (let i = 0; i < this.video.textTracks.length; i++) {
      const tt = this.video.textTracks[i];
      if (index === null) {
        tt.mode = 'disabled';
      } else {
        tt.mode = i === index || this.hls ? 'hidden' : 'disabled';
      }
    }

    if (index === null) {
      this.callbacks.onSubtitleCue('');
    }

    this.subtitleTracks = this.subtitleTracks.map((t) => ({
      ...t,
      active: index !== null && t.index === index,
    }));
    this.callbacks.onTracksUpdate([...this.audioTracks], [...this.subtitleTracks]);
  }

  setSubtitleSyncOffset(_offsetMs: number): void {
    // Web cue timing offset is supported natively on Tizen AVPlay; kept as no-op on HTML5
  }

  setAspectRatio(mode: 'contain' | 'cover' | 'stretch'): void {
    this.video.style.objectFit =
      mode === 'cover' ? 'cover' : mode === 'stretch' ? 'fill' : 'contain';
  }

  suspend(): void {
    this.video.pause();
  }

  restore(): void {
    void this.video.play().catch(() => {});
  }

  destroy(): void {
    this.destroyed = true;
    this.video.removeEventListener('playing', this.onPlaying);
    this.video.removeEventListener('pause', this.onPause);
    this.video.removeEventListener('waiting', this.onWaiting);
    this.video.removeEventListener('timeupdate', this.onTimeUpdate);
    this.video.removeEventListener('ended', this.onEnded);
    this.video.removeEventListener('loadedmetadata', this.onLoadedMetadata);
    this.video.removeEventListener('error', this.onVideoError);
    this.cleanupEngines();
  }
}
