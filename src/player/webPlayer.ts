import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import { resolveNetworkUrl } from '../services/urlParser';
import {
  canPlayDirectly,
  FfmpegSession,
  needsVideoTranscode,
  probeMedia,
  type MediaProbe,
  type ProbedTrack,
} from './ffmpegSource';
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
  private engineLabel: 'HLS.js' | 'MPEG-TS.js' | 'HTML5 Video' | 'FFmpeg' =
    'HTML5 Video';
  private loadId = 0;
  private syncOffsetSec = 0;
  private reconnect = new LiveReconnect((url, options) => void this.openSource(url, options));
  // Set while a movie file is played through FFmpeg (PC only)
  private remux: {
    url: string;
    probe: MediaProbe;
    audio?: number;
    transcode: boolean;
    session: FfmpegSession;
    startedAt: number;
  } | null = null;
  private pendingSeek: number | null = null;
  private seekTimer: ReturnType<typeof setTimeout> | null = null;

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
    if (this.destroyed || this.reconnect.pending) return;
    this.reconnect.playing();
    this.callbacks.onStateChange('playing');
    this.emitStats();
  };

  private onPause = () => {
    if (this.destroyed || this.video.ended || this.reconnect.pending) return;
    this.reconnect.interrupted();
    this.callbacks.onStateChange('paused');
  };

  private onWaiting = () => {
    if (this.destroyed) return;
    this.reconnect.interrupted();
    this.callbacks.onStateChange('buffering');
  };

  private onTimeUpdate = () => {
    if (this.destroyed) return;
    const isLive = this.currentOptions?.isLive ?? false;
    if (this.pendingSeek !== null) return;
    this.callbacks.onTimeUpdate(this.position(), isLive ? 0 : this.duration());
    this.syncActiveTextTrackCue();
  };

  private position(): number {
    return (this.remux?.session.offset ?? 0) + (this.video.currentTime || 0);
  }

  private duration(): number {
    if (this.remux) return this.remux.probe.duration;
    return Number.isFinite(this.video.duration) ? this.video.duration : 0;
  }

  private onEnded = () => {
    if (this.destroyed) return;
    // The converted stream also ends when the connection drops: continue from the same position
    if (this.remux && this.duration() - this.position() > 30 && this.resumeRemux()) return;
    // A live stream only ends when the connection drops
    if (this.currentOptions?.isLive) {
      if (this.tryRecover()) return;
      this.callbacks.onStateChange('error');
      this.callbacks.onError('Yayın bağlantısı kesildi.');
      return;
    }
    this.callbacks.onStateChange('ended');
    this.callbacks.onEnded();
  };

  private onLoadedMetadata = () => {
    if (this.destroyed) return;
    if (
      this.currentOptions &&
      !this.remux &&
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
    if (this.remux) {
      // The browser found no decoder for the video and would only play the sound
      if (this.video.videoWidth === 0 && !this.remux.transcode) this.transcodeRemux();
      return;
    }
    if (!this.hls) {
      this.refreshNativeTracks();
    }
  };

  private onVideoError = () => {
    if (this.destroyed) return;
    if (this.remux) {
      if (this.remux.probe.video!.codec !== 'h264' && !this.remux.transcode) {
        this.transcodeRemux();
        return;
      }
      if (this.resumeRemux()) return;
    }
    if (this.tryRecover()) return;
    const mediaErr = this.video.error;
    const codeMsg = mediaErr ? `Kod ${mediaErr.code}` : 'Bilinmeyen medya hatası';
    this.callbacks.onStateChange('error');
    this.callbacks.onError(
      `Tarayıcı bu akışı çözemedi (${codeMsg}). Not: MKV/AC3/H265 akışlar PC tarayıcısında sınırlı olabilir, Samsung TV AVPlay donanımında doğrudan çalışır.`
    );
  };

  /** Live: schedules a reconnect. VOD: tries the fallback URL once. */
  private tryRecover(): boolean {
    if (this.currentOptions?.isLive) {
      this.loadId++;
      if (!this.reconnect.schedule()) return false;
      this.cleanupEngines();
      this.callbacks.onStateChange('buffering');
      return true;
    }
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
    this.reconnect.reset(options);
    this.setAspectRatio(options.aspectRatio || 'contain');
    await this.openSource(options.url, options);
  }

  private cleanupEngines(): void {
    if (this.seekTimer) clearTimeout(this.seekTimer);
    this.pendingSeek = null;
    this.remux?.session.close();
    this.remux = null;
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
    const loadId = ++this.loadId;
    this.cleanupEngines();
    this.callbacks.onStateChange('loading');
    const isStale = () => this.destroyed || loadId !== this.loadId;
    const onPlayRejected = () => {
      if (!isStale()) this.callbacks.onStateChange('paused');
    };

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
        void this.video.play().catch(onPlayRejected);
      });

      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => this.refreshHlsTracks(options));
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => this.refreshHlsTracks(options));
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => this.refreshHlsTracks(options, false));
      hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, () => this.refreshHlsTracks(options, false));
      hls.on(Hls.Events.LEVEL_SWITCHED, () => this.emitStats());

      let recoveredMedia = false;
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (isStale()) return;
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            if (this.tryRecover()) return;
            if (options.isLive) {
              this.failHls(data.details);
            } else {
              hls.startLoad();
            }
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            // One in-place recovery per live connection, then a full reconnect
            if (!options.isLive || !recoveredMedia) {
              recoveredMedia = true;
              this.reconnect.interrupted();
              hls.recoverMediaError();
            } else if (!this.tryRecover()) {
              this.failHls(data.details);
            }
          } else if (!this.tryRecover()) {
            this.failHls(data.details);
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
          // Loaded inside a worker, where a relative address cannot be resolved
          url: new URL(url, window.location.href).href,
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
        if (isStale() || this.tryRecover()) return;
        this.callbacks.onStateChange('error');
        this.callbacks.onError(`MPEG-TS yayın hatası (${errType}: ${errDetail})`);
      });
      if (options.isLive) {
        tsPlayer.on(mpegts.Events.LOADING_COMPLETE, () => {
          if (isStale()) return;
          // Play what is already buffered first; onEnded reconnects after that
          const { buffered } = this.video;
          if (buffered.length && buffered.end(buffered.length - 1) > this.video.currentTime) return;
          if (this.tryRecover()) return;
          this.callbacks.onStateChange('error');
          this.callbacks.onError('MPEG-TS yayın hatası (yayın bağlantısı kesildi)');
        });
      }
      tsPlayer.attachMediaElement(this.video);
      tsPlayer.load();
      void this.video.play().catch(onPlayRejected);
      this.callbacks.onTracksUpdate([], []);
      this.emitStats();
      return;
    }

    if (!options.isLive && options.useDevProxy !== false) {
      const probe = await probeMedia(rawUrl);
      if (isStale()) return;
      if (probe && !canPlayDirectly(probe)) {
        this.startRemux(rawUrl, probe, options);
        return;
      }
      if (probe) this.audioTracks = probe.audio.map((t) => this.toMediaTrack(t, true));
    }

    this.engineLabel = 'HTML5 Video';
    this.video.src = url;
    this.video.load();
    void this.video.play().catch(onPlayRejected);
  }

  private failHls(details: string): void {
    this.callbacks.onStateChange('error');
    this.callbacks.onError(`HLS oynatma hatası: ${details}`);
  }

  private toMediaTrack(track: ProbedTrack, active: boolean): MediaTrack {
    const label = formatLanguageLabel(track.language, track.title);
    return {
      id: `file-${track.streamIndex}`,
      index: track.streamIndex,
      label: track.channels ? `${label} • ${track.channels}ch` : label,
      language: normalizeLangCode(track.language),
      codec: track.codec.toUpperCase(),
      active,
    };
  }

  private startRemux(url: string, probe: MediaProbe, options: LoadOptions): void {
    const speaks = (t: ProbedTrack, lang?: string) => normalizeLangCode(t.language) === lang;
    const audio =
      probe.audio.find((t) => speaks(t, options.preferredAudioLang)) ||
      probe.audio.find((t) => t.isDefault) ||
      probe.audio[0];
    const subtitle = probe.subtitles
      .filter((t) => speaks(t, options.preferredSubtitleLang))
      .sort((a, b) => Number(a.forced) - Number(b.forced))[0];

    this.engineLabel = 'FFmpeg';
    this.audioTracks = probe.audio.map((t) => this.toMediaTrack(t, t === audio));
    this.subtitleTracks = probe.subtitles.map((t) => this.toMediaTrack(t, t === subtitle));
    this.activeSubtitleIndex = subtitle?.streamIndex ?? null;
    this.callbacks.onTracksUpdate([...this.audioTracks], [...this.subtitleTracks]);
    this.openRemux(
      { url, probe, audio: audio?.streamIndex, transcode: needsVideoTranscode(probe) },
      options.startPositionSec || 0
    );
  }

  private openRemux(
    source: { url: string; probe: MediaProbe; audio?: number; transcode: boolean },
    start: number
  ): void {
    this.remux?.session.close();
    const session = new FfmpegSession(source.url, source.probe, { ...source, start });
    this.remux = { ...source, session, startedAt: start };
    this.callbacks.onStateChange('loading');
    this.video.src = session.src;
    void this.video.play().catch(() => {
      if (this.remux?.session === session) this.callbacks.onStateChange('paused');
    });
  }

  private transcodeRemux(): void {
    if (this.remux) this.openRemux({ ...this.remux, transcode: true }, this.position());
  }

  /** Restarts after a dropped connection, but only if the last attempt made progress. */
  private resumeRemux(): boolean {
    if (!this.remux || this.position() - this.remux.startedAt < 5) return false;
    this.openRemux(this.remux, this.position());
    return true;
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
    if (this.remux) {
      const time = this.position() - this.syncOffsetSec;
      const text = this.remux.session.textAt(this.activeSubtitleIndex, time);
      this.callbacks.onSubtitleCue(cleanSubtitleText(text));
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
    if (this.remux) {
      this.seekRemux(seconds);
      return;
    }
    const dur = Number.isFinite(this.video.duration) ? this.video.duration : seconds;
    const clamped = Math.max(0, Math.min(seconds, dur));
    try {
      this.video.currentTime = clamped;
    } catch {
      // Ignore
    }
  }

  private seekRemux(seconds: number): void {
    const target = Math.max(0, Math.min(seconds, this.duration() - 1));
    const local = target - this.remux!.session.offset;
    const { buffered } = this.video;
    if (this.seekTimer) clearTimeout(this.seekTimer);
    for (let i = 0; i < buffered.length; i++) {
      if (local >= buffered.start(i) && local < buffered.end(i) - 1) {
        this.pendingSeek = null;
        this.video.currentTime = local;
        return;
      }
    }
    // Wait for repeated key presses to finish before restarting FFmpeg at the new position
    this.pendingSeek = target;
    this.callbacks.onTimeUpdate(target, this.duration());
    this.callbacks.onSubtitleCue('');
    this.seekTimer = setTimeout(() => {
      this.pendingSeek = null;
      if (this.remux) this.openRemux(this.remux, target);
    }, 400);
  }

  seekBy(deltaSeconds: number): void {
    this.seekTo((this.pendingSeek ?? this.position()) + deltaSeconds);
  }

  selectAudioTrack(index: number): void {
    if (this.remux) {
      if (this.remux.audio === index) return;
      this.audioTracks = this.audioTracks.map((t) => ({ ...t, active: t.index === index }));
      this.callbacks.onTracksUpdate([...this.audioTracks], [...this.subtitleTracks]);
      this.openRemux({ ...this.remux, audio: index }, this.pendingSeek ?? this.position());
      return;
    }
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

  setSubtitleSyncOffset(offsetMs: number): void {
    // Only applies to subtitles read from movie files; HLS cues are timed by the browser
    this.syncOffsetSec = offsetMs / 1000;
  }

  setAspectRatio(mode: 'contain' | 'cover' | 'stretch'): void {
    this.video.style.objectFit =
      mode === 'cover' ? 'cover' : mode === 'stretch' ? 'fill' : 'contain';
  }

  suspend(): void {
    this.reconnect.suspend();
    this.video.pause();
  }

  restore(): void {
    if (this.reconnect.restore()) return;
    void this.video.play().catch(() => {});
  }

  destroy(): void {
    this.destroyed = true;
    this.loadId++;
    this.reconnect.cancel();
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
