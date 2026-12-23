export type PlaybackState =
  | 'idle'
  | 'loading'
  | 'buffering'
  | 'playing'
  | 'paused'
  | 'ended'
  | 'error';

export interface MediaTrack {
  id: string;
  index: number;
  label: string;
  language: string;
  codec?: string;
  channels?: string;
  active: boolean;
}

export interface StreamStats {
  engine: 'Samsung AVPlay (Donanım)' | 'HLS.js' | 'MPEG-TS.js' | 'HTML5 Video' | 'FFmpeg';
  resolution?: string;
  bitrateKbps?: number;
  codec?: string;
  isLive: boolean;
}

export interface PlayerCallbacks {
  onStateChange: (state: PlaybackState) => void;
  onTimeUpdate: (currentSec: number, durationSec: number) => void;
  onBufferingProgress: (percent: number) => void;
  onTracksUpdate: (audioTracks: MediaTrack[], subtitleTracks: MediaTrack[]) => void;
  onSubtitleCue: (text: string) => void;
  onStatsUpdate: (stats: StreamStats) => void;
  onError: (message: string) => void;
  onEnded: () => void;
}

export interface LoadOptions {
  url: string;
  fallbackUrl?: string;
  isLive: boolean;
  startPositionSec?: number;
  lowLatencyLive?: boolean;
  aspectRatio?: 'contain' | 'cover' | 'stretch';
  preferredAudioLang?: 'tr' | 'en' | 'orig';
  preferredSubtitleLang?: 'tr' | 'en' | 'off';
  useDevProxy?: boolean;
}

export interface PlayerEngine {
  readonly engineType: 'avplay' | 'web';
  load(options: LoadOptions): Promise<void>;
  play(): void;
  pause(): void;
  togglePlayPause(): void;
  seekTo(seconds: number): void;
  seekBy(deltaSeconds: number): void;
  selectAudioTrack(index: number): void;
  selectSubtitleTrack(index: number | null): void;
  setSubtitleSyncOffset(offsetMs: number): void;
  setAspectRatio(mode: 'contain' | 'cover' | 'stretch'): void;
  suspend(): void;
  restore(): void;
  destroy(): void;
}

const LANG_MAP: Record<string, string> = {
  tr: 'Türkçe',
  tur: 'Türkçe',
  turkish: 'Türkçe',
  en: 'İngilizce',
  eng: 'İngilizce',
  english: 'İngilizce',
  de: 'Almanca',
  deu: 'Almanca',
  ger: 'Almanca',
  fr: 'Fransızca',
  fra: 'Fransızca',
  fre: 'Fransızca',
  es: 'İspanyolca',
  spa: 'İspanyolca',
  it: 'İtalyanca',
  ita: 'İtalyanca',
  ru: 'Rusça',
  rus: 'Rusça',
  ar: 'Arapça',
  ara: 'Arapça',
  ja: 'Japonca',
  jpn: 'Japonca',
  ko: 'Korece',
  kor: 'Korece',
  pt: 'Portekizce',
  por: 'Portekizce',
  nl: 'Felemenkçe',
  nld: 'Felemenkçe',
  pl: 'Lehçe',
  pol: 'Lehçe',
  und: 'Orijinal',
  qaa: 'Orijinal',
};

export function normalizeLangCode(raw?: string): string {
  if (!raw) return 'und';
  const clean = raw.toLowerCase().trim().split(/[-_]/)[0];
  if (clean === 'tur' || clean === 'turkish') return 'tr';
  if (clean === 'eng' || clean === 'english') return 'en';
  if (clean === 'ger' || clean === 'deu') return 'de';
  if (clean === 'fre' || clean === 'fra') return 'fr';
  return clean || 'und';
}

export function formatLanguageLabel(lang?: string, fallbackName?: string): string {
  const code = (lang || '').toLowerCase().trim().split(/[-_]/)[0];
  const mapped = LANG_MAP[code];
  if (fallbackName && fallbackName.toLowerCase() !== code && !/^track\s*\d+$/i.test(fallbackName)) {
    return mapped && !fallbackName.toLowerCase().includes(mapped.toLowerCase())
      ? `${mapped} (${fallbackName})`
      : fallbackName;
  }
  return mapped || (lang ? lang.toUpperCase() : 'Varsayılan');
}

export function cleanSubtitleText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\{\\[^}]*\}/g, '') // Strip ASS/SSA style overrides like {\an8}
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[^>]+(>|$)/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .trim();
}
