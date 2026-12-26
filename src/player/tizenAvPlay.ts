import { logTv } from '../services/tvDiagnostics';
import {
  cleanSubtitleText,
  formatLanguageLabel,
  isMeaningfulTrackName,
  normalizeLangCode,
  type LoadOptions,
  type MediaTrack,
  type PlayerCallbacks,
  type PlayerEngine,
} from './types';
import { fetchMkvTrackMetadata, formatMkvCodecShort, type MkvMetadataResult } from './mkvTrackMeta';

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

// Samsung exposes one native player per app. A new load must drain any
// deferred teardown before opening a different stream on the same plane.
let pendingRelease: (() => void) | null = null;

function getAvPlay(): SamsungAvPlayApi | null {
  const w = window as unknown as { webapis?: { avplay?: SamsungAvPlayApi } };
  return w.webapis?.avplay || null;
}

function parseExtraInfo(raw: string): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const normalized: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v === undefined || v === null) continue;
      const strVal = String(v).trim();
      normalized[k] = strVal;
      normalized[k.toLowerCase()] = strVal;
    }
    return normalized;
  } catch {
    return {};
  }
}

function pickFirst(info: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    const v = info[k] || info[k.toLowerCase()];
    if (v && v.trim()) return v.trim();
  }
  return '';
}

function formatAvPlayCodecHint(raw?: string): string {
  if (!raw) return '';
  const up = raw.toUpperCase().trim();
  if (!up || /^-?\d+$/.test(up) || up === 'TEXT' || up === 'UNKNOWN') return '';
  if (up.includes('SRT') || up.includes('UTF8') || up.includes('SUBRIP')) return 'SRT';
  if (up.includes('ASS') || up.includes('SSA')) return 'ASS';
  if (up.includes('VTT')) return 'VTT';
  if (up.includes('TTML')) return 'TTML';
  if (up.includes('PGS') || up.includes('HDMV')) return 'PGS';
  return '';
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
  private attempt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private ready = false;
  private paused = false;
  private pendingSeek: number | null = null;
  private seekStarted: number | null = null;
  private currentUrl = '';
  private savedTracks?: { audio: number | null; subtitle: number | null };
  private destroyed = false;
  private loadSessionId = 0;
  private mkvMetaCache: MkvMetadataResult | null = null;
  private retriedTrackDiscovery = false;

  constructor(callbacks: PlayerCallbacks) {
    this.callbacks = callbacks;
  }

  async load(options: LoadOptions): Promise<void> {
    if (this.destroyed) return;
    pendingRelease?.();
    this.currentOptions = options;
    this.attempt = 0;
    this.pendingSeek = null;
    this.seekStarted = null;
    this.savedTracks = undefined;
    this.paused = false;
    this.currentSec = options.startPositionSec || 0;
    await this.openUrl(options.url, options);
  }

  private async openUrl(url: string, options: LoadOptions): Promise<void> {
    if (this.destroyed) return;
    const avplay = getAvPlay();
    if (!avplay) {
      this.callbacks.onError('Samsung AVPlay API bu cihazda bulunamadı.');
      return;
    }

    clearTimeout(this.timer);
    this.ready = false;
    this.durationSec = 0;
    this.currentUrl = url;
    this.activeAudioIndex = this.activeSubtitleIndex = null;
    this.audioTracks = [];
    this.subtitleTracks = [];
    this.clearSubtitleTimer();
    this.callbacks.onSubtitleCue('');
    this.callbacks.onStateChange('loading');
    this.loadSessionId += 1;
    const sessionId = this.loadSessionId;
    const current = () => !this.destroyed && this.loadSessionId === sessionId;
    if (!this.savedTracks) this.mkvMetaCache = null;
    this.retriedTrackDiscovery = false;
    const started = performance.now();
    const failed = () => {
      if (!current()) return;
      // Firmware can report both onerror and prepareAsync failure for one URL.
      this.loadSessionId++;
      this.ready = false;
      clearTimeout(this.timer);
      const alternate = options.fallbackUrl && options.fallbackUrl !== options.url;
      const retries = (alternate ? 1 : 0) + (options.isLive ? 1 : 0);
      if (this.attempt < retries) {
        const fallback = alternate && this.attempt === 0;
        this.attempt++;
        logTv('stream-retry', started);
        this.callbacks.onStateChange('loading');
        this.timer = setTimeout(() => {
          if (!this.destroyed) void this.openUrl(fallback ? options.fallbackUrl! : options.url, options);
        }, fallback ? 80 : 450);
        return;
      }
      // Invalidate a timed-out native prepare before it can start in the background.
      try {
        if (avplay.getState() !== 'NONE') avplay.close();
      } catch {
        logTv('avplay-close-error');
      }
      this.callbacks.onStateChange('error');
      this.callbacks.onError('Yayın açılamadı. Tekrar deneyin veya başka bir içerik seçin.');
    };
    this.timer = setTimeout(failed, options.isLive ? 12000 : 25000);

    try {
      const state = avplay.getState();
      if (state && state !== 'NONE' && state !== 'IDLE') {
        avplay.stop();
      }
      if (state !== 'NONE') avplay.close();
    } catch {
      // Ignore cleanup errors on cold start
    }

    try {
      avplay.open(url);
      // Tizen TV logical video plane is 1920x1080 even on 4K S90D OLED panels (scales natively to 4K HDR)
      avplay.setDisplayRect(0, 0, 1920, 1080);
      this.setAspectRatio(options.aspectRatio || 'contain');

      // Tune buffer for low-latency Live TV vs smooth 4K VOD
      try {
        if (options.isLive && options.lowLatencyLive !== false) {
          avplay.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', 1);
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
          if (current()) this.callbacks.onStateChange('buffering');
        },
        onbufferingprogress: (percent: unknown) => {
          if (current()) this.callbacks.onBufferingProgress(Number(percent) || 0);
        },
        onbufferingcomplete: () => {
          if (current()) {
            this.callbacks.onBufferingProgress(100);
            if (this.ready) this.callbacks.onStateChange(this.paused ? 'paused' : 'playing');
            // Some Tizen firmware populates MKV track_lang only after initial buffer fills
            if (
              !this.retriedTrackDiscovery &&
              this.subtitleTracks.length > 0 &&
              this.subtitleTracks.every((t) => t.language === 'und')
            ) {
              this.retriedTrackDiscovery = true;
              this.discoverTracks(options, sessionId, false);
            }
          }
        },
        oncurrentplaytime: (currentTimeMs: unknown) => {
          if (!current() || !this.ready || options.isLive) return;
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
          this.callbacks.onTimeUpdate(sec, this.durationSec);
        },
        onstreamcompleted: () => {
          if (!current()) return;
          if (options.isLive) {
            failed();
          } else {
            this.callbacks.onStateChange('ended');
            this.callbacks.onEnded();
          }
        },
        onsubtitlechange: (durationMs: unknown, text: unknown) => {
          if (!current()) return;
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
        onerror: failed,
      });

      const resumeMs = options.isLive ? 0 : Math.floor((options.startPositionSec || 0) * 1000);
      const playReady = () => {
        if (!current()) return;
        try {
          avplay.play();
          if (!current()) return;
          clearTimeout(this.timer);
          if (this.paused) avplay.pause();
          this.ready = true;
          this.callbacks.onStateChange(this.paused ? 'paused' : 'playing');
          if (this.seekStarted !== null) {
            logTv('seek-ready', this.seekStarted);
            this.seekStarted = null;
          } else {
            logTv('stream-ready', started);
          }
          if (options.isLive) {
            // Only reset the retry budget once the channel has stayed up.
            this.timer = setTimeout(() => { if (current()) this.attempt = 0; }, 30000);
          }
          if (this.pendingSeek !== null) this.seekTo(this.pendingSeek);
        } catch {
          failed();
        }
      };
      const prepare = (retrySeek: boolean) => {
        if (!current()) return;
        try {
          avplay.prepareAsync(() => {
            if (!current()) return;
            try {
              const rawDur = options.isLive ? 0 : avplay.getDuration();
              this.durationSec = options.isLive || rawDur <= 0 ? 0 : rawDur / 1000;
            } catch {
              this.durationSec = 0;
            }
            this.discoverTracks(options, sessionId, !this.savedTracks);
            if (this.savedTracks) {
              const { audio, subtitle } = this.savedTracks;
              if (audio !== null && audio !== this.activeAudioIndex) this.selectAudioTrack(audio);
              if (subtitle !== this.activeSubtitleIndex) this.selectSubtitleTrack(subtitle);
              this.savedTracks = undefined;
            }
            if (!retrySeek) return playReady();
            const resumeFailed = () => {
              if (!current()) return;
              logTv('seek-error');
              playReady();
            };
            try {
              avplay.seekTo(resumeMs, playReady, resumeFailed);
            } catch {
              resumeFailed();
            }
          }, failed);
        } catch {
          failed();
        }
      };

      // Set the starting point in IDLE so AVPlay buffers only once. Older
      // firmware that rejects this can retry in READY after preparation.
      if (resumeMs) {
        try {
          avplay.seekTo(resumeMs, () => prepare(false), () => prepare(true));
        } catch {
          prepare(true);
        }
      } else {
        prepare(false);
      }
    } catch {
      failed();
    }
  }

  private discoverTracks(options: LoadOptions, sessionId: number, allowMkvFetch: boolean): void {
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

      const rawAudio = total.filter((t) => t.type === 'AUDIO');
      const rawText = total.filter((t) => t.type === 'TEXT');

      this.audioTracks = rawAudio.map((t, idx) => {
        const info = parseExtraInfo(t.extra_info);
        const rawLang = pickFirst(info, ['language', 'track_lang', 'lang', 'language_code', 'iso_lang']);
        const rawTitle = pickFirst(info, ['name', 'title', 'track_title', 'track_name', 'label']);
        const lang = normalizeLangCode(rawLang);
        const channels = info.channels ? `${info.channels}ch` : undefined;
        const codec = info.codec || info.fourCC;
        const label = formatLanguageLabel(lang, rawTitle, `Ses #${idx + 1}`);
        const active =
          this.activeAudioIndex !== null
            ? this.activeAudioIndex === t.index
            : currentByType.get('AUDIO') === t.index || (idx === 0 && !currentByType.has('AUDIO'));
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

      this.subtitleTracks = rawText.map((t, idx) => {
        const info = parseExtraInfo(t.extra_info);
        const rawLang = pickFirst(info, ['track_lang', 'language', 'lang', 'language_code', 'iso_lang']);
        // IMPORTANT: NEVER pass info.subtitle_type ("-1", "0", ...) as a display name!
        const rawTitle = pickFirst(info, ['name', 'title', 'track_title', 'track_name', 'subtitle_name', 'label']);
        const lang = normalizeLangCode(rawLang);
        const codecHint = formatAvPlayCodecHint(info.fourCC || info.codec);
        const baseLabel = formatLanguageLabel(lang, rawTitle, `Altyazı #${idx + 1}`);
        const label =
          lang === 'und' && !isMeaningfulTrackName(rawTitle) && codecHint
            ? `${baseLabel} (${codecHint})`
            : baseLabel;
        const active =
          this.activeSubtitleIndex !== null
            ? this.activeSubtitleIndex === t.index
            : currentByType.get('TEXT') === t.index;
        return {
          id: `text-${t.index}`,
          index: t.index,
          label,
          language: lang,
          codec: codecHint || undefined,
          active,
        };
      });

      // If MKV metadata was already fetched for this stream, apply it immediately
      if (this.mkvMetaCache) {
        this.applyMkvMetadata(this.mkvMetaCache);
      }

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
        if (match && match.index !== this.activeSubtitleIndex) {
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

      // Samsung AVPlay's MKV demuxer omits modern BCP-47 LanguageIETF / Name tags on TEXT tracks.
      // Recover real subtitle & audio language names asynchronously via a tiny 256 KB Range request!
      const needsSubEnrich = this.subtitleTracks.some((t) => t.language === 'und');
      const needsAudioEnrich = this.audioTracks.some((t) => t.language === 'und');
      if (allowMkvFetch && !options.isLive && (needsSubEnrich || needsAudioEnrich)) {
        void fetchMkvTrackMetadata(options.url, options.useDevProxy).then((meta) => {
          if (this.destroyed || this.loadSessionId !== sessionId || !meta) return;
          this.mkvMetaCache = meta;
          const changed = this.applyMkvMetadata(meta);
          if (!changed) return;

          // If user prefers a subtitle language (e.g. 'tr') and none is active yet, select it now!
          if (
            options.preferredSubtitleLang &&
            options.preferredSubtitleLang !== 'off' &&
            this.activeSubtitleIndex === null
          ) {
            const preferred = this.subtitleTracks.find(
              (t) => t.language === options.preferredSubtitleLang
            );
            if (preferred) {
              this.selectSubtitleTrack(preferred.index);
              return;
            }
          }

          this.callbacks.onTracksUpdate([...this.audioTracks], [...this.subtitleTracks]);
        });
      }
    } catch {
      this.callbacks.onTracksUpdate([], []);
    }
  }

  private applyMkvMetadata(meta: MkvMetadataResult): boolean {
    let changed = false;

    if (meta.subtitles.length > 0 && this.subtitleTracks.length > 0) {
      this.subtitleTracks = this.subtitleTracks.map((track, idx) => {
        const mkv = meta.subtitles[idx];
        if (!mkv) return track;

        const ietfNorm = mkv.languageIetf ? normalizeLangCode(mkv.languageIetf) : 'und';
        const rawLang =
          mkv.languageIetf && ietfNorm !== 'und'
            ? mkv.languageIetf
            : mkv.language || mkv.languageIetf || '';
        const lang = rawLang ? normalizeLangCode(rawLang) : track.language;
        const nameParts: string[] = [];
        if (isMeaningfulTrackName(mkv.name)) nameParts.push(mkv.name!.trim());
        if (mkv.forced && !nameParts.some((p) => /forced|zorunlu/i.test(p))) {
          nameParts.push('Zorunlu');
        }
        const detailName = nameParts.join(' • ');
        const codecHint = formatMkvCodecShort(mkv.codecId) || track.codec;
        const baseLabel = formatLanguageLabel(
          rawLang || lang,
          detailName || undefined,
          `Altyazı #${idx + 1}`
        );
        const label =
          lang === 'und' && !detailName && codecHint ? `${baseLabel} (${codecHint})` : baseLabel;

        if (label !== track.label || lang !== track.language) {
          changed = true;
          return { ...track, label, language: lang, codec: codecHint || track.codec };
        }
        return track;
      });
    }

    if (meta.audio.length > 0 && this.audioTracks.length > 0) {
      this.audioTracks = this.audioTracks.map((track, idx) => {
        if (track.language !== 'und') return track;
        const mkv = meta.audio[idx];
        if (!mkv) return track;

        const ietfNorm = mkv.languageIetf ? normalizeLangCode(mkv.languageIetf) : 'und';
        const rawLang =
          mkv.languageIetf && ietfNorm !== 'und'
            ? mkv.languageIetf
            : mkv.language || mkv.languageIetf || '';
        const lang = rawLang ? normalizeLangCode(rawLang) : track.language;
        if (lang === 'und' && !isMeaningfulTrackName(mkv.name)) return track;

        const baseLabel = formatLanguageLabel(
          rawLang || lang,
          isMeaningfulTrackName(mkv.name) ? mkv.name : undefined,
          `Ses #${idx + 1}`
        );
        const label = track.channels ? `${baseLabel} • ${track.channels}` : baseLabel;
        if (label !== track.label || lang !== track.language) {
          changed = true;
          return { ...track, label, language: lang };
        }
        return track;
      });
    }

    return changed;
  }

  play(): void {
    this.paused = false;
    if (!this.ready) return;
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
    this.paused = true;
    if (!this.ready) return;
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      avplay.pause();
      this.callbacks.onStateChange('paused');
    } catch {
      // Ignore
    }
  }

  togglePlayPause(): void {
    if (this.paused) this.play();
    else this.pause();
  }

  seekTo(seconds: number): void {
    const options = this.currentOptions;
    if (this.destroyed || !options || options.isLive || !Number.isFinite(seconds)) return;
    this.pendingSeek = Math.max(0, seconds);
    if (!this.ready) return;
    // On the S90D a PLAYING seek blocks the UI thread for seconds, even
    // with callbacks. Start a fresh IDLE stream and prepare asynchronously.
    // Coalesce remote commands and paint feedback before stopping the decoder.
    clearTimeout(this.timer);
    this.callbacks.onStateChange('buffering');
    this.timer = setTimeout(() => {
      if (this.destroyed || !this.ready || this.pendingSeek === null) return;
      const target = Math.min(this.pendingSeek, this.durationSec || this.pendingSeek);
      this.pendingSeek = null;
      this.seekStarted = performance.now();
      this.savedTracks = { audio: this.activeAudioIndex, subtitle: this.activeSubtitleIndex };
      void this.openUrl(this.currentUrl, { ...options, startPositionSec: target });
    }, 80);
  }

  seekBy(deltaSeconds: number): void {
    this.seekTo((this.pendingSeek ?? this.currentSec) + deltaSeconds);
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
    const avplay = getAvPlay();
    if (!avplay?.setSubtitlePosition) return;
    try {
      avplay.setSubtitlePosition(offsetMs);
    } catch {
      // Optional on some firmware
    }
  }

  setAspectRatio(mode: 'contain' | 'cover' | 'stretch'): void {
    const avplay = getAvPlay();
    if (!avplay) return;
    if (this.currentOptions) this.currentOptions = { ...this.currentOptions, aspectRatio: mode };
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
    const avplay = getAvPlay();
    if (!avplay) return;
    try {
      avplay.suspend();
    } catch {
      // Ignore
    }
  }

  restore(): void {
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
    if (this.destroyed) return;
    this.destroyed = true;
    clearTimeout(this.timer);
    this.clearSubtitleTimer();
    const avplay = getAvPlay();
    if (!avplay) return;

    // stop() can block for hundreds of milliseconds. Let the browser paint
    // the restored UI first. Keep a timeout for suspended animation frames.
    const release = () => {
      if (pendingRelease !== release) return;
      pendingRelease = null;
      clearTimeout(timeout);
      const started = performance.now();
      try {
        const state = avplay.getState();
        if (state === 'NONE') return;
        if (state !== 'IDLE') avplay.stop();
      } catch {
        logTv('avplay-stop-error');
      }
      try {
        avplay.close();
      } catch {
        logTv('avplay-close-error');
      }
      logTv('avplay-release', started);
    };
    pendingRelease = release;
    const timeout = setTimeout(release, 120);
    if (document.hidden) release();
    else requestAnimationFrame(() => setTimeout(release, 0));
  }
}
