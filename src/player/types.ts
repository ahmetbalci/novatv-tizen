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
  engine: 'Samsung AVPlay (Donanım)' | 'HLS.js' | 'MPEG-TS.js' | 'HTML5 Video';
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
  german: 'Almanca',
  fr: 'Fransızca',
  fra: 'Fransızca',
  fre: 'Fransızca',
  french: 'Fransızca',
  es: 'İspanyolca',
  spa: 'İspanyolca',
  spanish: 'İspanyolca',
  it: 'İtalyanca',
  ita: 'İtalyanca',
  italian: 'İtalyanca',
  ru: 'Rusça',
  rus: 'Rusça',
  russian: 'Rusça',
  ar: 'Arapça',
  ara: 'Arapça',
  arabic: 'Arapça',
  ja: 'Japonca',
  jpn: 'Japonca',
  japanese: 'Japonca',
  ko: 'Korece',
  kor: 'Korece',
  korean: 'Korece',
  zh: 'Çince',
  zho: 'Çince',
  chi: 'Çince',
  chinese: 'Çince',
  pt: 'Portekizce',
  por: 'Portekizce',
  portuguese: 'Portekizce',
  nl: 'Felemenkçe',
  nld: 'Felemenkçe',
  dut: 'Felemenkçe',
  dutch: 'Felemenkçe',
  pl: 'Lehçe',
  pol: 'Lehçe',
  polish: 'Lehçe',
  sv: 'İsveççe',
  swe: 'İsveççe',
  no: 'Norveççe',
  nor: 'Norveççe',
  nob: 'Norveççe',
  nb: 'Norveççe',
  nn: 'Norveççe',
  da: 'Danca',
  dan: 'Danca',
  fi: 'Fince',
  fin: 'Fince',
  el: 'Yunanca',
  ell: 'Yunanca',
  gre: 'Yunanca',
  he: 'İbranice',
  heb: 'İbranice',
  iw: 'İbranice',
  hi: 'Hintçe',
  hin: 'Hintçe',
  id: 'Endonezce',
  ind: 'Endonezce',
  ms: 'Malayca',
  msa: 'Malayca',
  may: 'Malayca',
  th: 'Tayca',
  tha: 'Tayca',
  vi: 'Vietnamca',
  vie: 'Vietnamca',
  cs: 'Çekçe',
  ces: 'Çekçe',
  cze: 'Çekçe',
  hu: 'Macarca',
  hun: 'Macarca',
  ro: 'Rumence',
  ron: 'Rumence',
  rum: 'Rumence',
  uk: 'Ukraynaca',
  ukr: 'Ukraynaca',
  bg: 'Bulgarca',
  bul: 'Bulgarca',
  hr: 'Hırvatça',
  hrv: 'Hırvatça',
  sr: 'Sırpça',
  srp: 'Sırpça',
  sk: 'Slovakça',
  slk: 'Slovakça',
  slo: 'Slovakça',
  sl: 'Slovence',
  slv: 'Slovence',
  fa: 'Farsça',
  fas: 'Farsça',
  per: 'Farsça',
  az: 'Azerice',
  aze: 'Azerice',
  ku: 'Kürtçe',
  kur: 'Kürtçe',
  sq: 'Arnavutça',
  sqi: 'Arnavutça',
  alb: 'Arnavutça',
  bs: 'Boşnakça',
  bos: 'Boşnakça',
  mk: 'Makedonca',
  mkd: 'Makedonca',
  mac: 'Makedonca',
  ca: 'Katalanca',
  cat: 'Katalanca',
  eu: 'Baskça',
  eus: 'Baskça',
  baq: 'Baskça',
  gl: 'Galiçyaca',
  glg: 'Galiçyaca',
  is: 'İzlandaca',
  isl: 'İzlandaca',
  ice: 'İzlandaca',
  et: 'Estonca',
  est: 'Estonca',
  lt: 'Litvanca',
  lit: 'Litvanca',
  lv: 'Letonca',
  lav: 'Letonca',
  fil: 'Filipince',
  tl: 'Filipince',
  tgl: 'Filipince',
  ta: 'Tamilce',
  tam: 'Tamilce',
  te: 'Teluguca',
  tel: 'Teluguca',
  bn: 'Bengalce',
  ben: 'Bengalce',
  ur: 'Urduca',
  urd: 'Urduca',
  und: 'Orijinal',
  qaa: 'Orijinal',
};

const LANG_CANON: Record<string, string> = {
  tur: 'tr',
  turkish: 'tr',
  eng: 'en',
  english: 'en',
  ger: 'de',
  deu: 'de',
  german: 'de',
  fre: 'fr',
  fra: 'fr',
  french: 'fr',
  spa: 'es',
  spanish: 'es',
  ita: 'it',
  italian: 'it',
  rus: 'ru',
  russian: 'ru',
  ara: 'ar',
  arabic: 'ar',
  jpn: 'ja',
  kor: 'ko',
  zho: 'zh',
  chi: 'zh',
  por: 'pt',
  nld: 'nl',
  dut: 'nl',
  pol: 'pl',
  swe: 'sv',
  nor: 'no',
  nob: 'no',
  nb: 'no',
  dan: 'da',
  fin: 'fi',
  ell: 'el',
  gre: 'el',
  heb: 'he',
  iw: 'he',
  hin: 'hi',
  ind: 'id',
  msa: 'ms',
  may: 'ms',
  tha: 'th',
  vie: 'vi',
  ces: 'cs',
  cze: 'cs',
  hun: 'hu',
  ron: 'ro',
  rum: 'ro',
  ukr: 'uk',
  bul: 'bg',
  hrv: 'hr',
  srp: 'sr',
  slk: 'sk',
  slo: 'sk',
  slv: 'sl',
  fas: 'fa',
  per: 'fa',
  aze: 'az',
};

export function normalizeLangCode(raw?: string): string {
  if (!raw) return 'und';
  const trimmed = raw.toLowerCase().trim();
  if (!trimmed || trimmed === 'unknown' || trimmed === 'none' || /^-?\d+$/.test(trimmed)) {
    return 'und';
  }
  const primary = trimmed.split(/[-_]/)[0];
  return LANG_CANON[primary] || primary || 'und';
}

export function isMeaningfulTrackName(raw?: string): boolean {
  if (!raw) return false;
  const s = raw.trim();
  if (!s) return false;
  // Filter out Samsung AVPlay numeric enums like "-1", "0", "1" and generic "Track 1"
  if (/^-?\d+$/.test(s)) return false;
  if (/^(track|subtitle|sub|audio|stream|und|unknown|none)\s*#?\d*$/i.test(s)) return false;
  return true;
}

export function formatLanguageLabel(
  lang?: string,
  fallbackName?: string,
  unknownFallback?: string
): string {
  const rawCode = (lang || '').toLowerCase().trim();
  const code = rawCode.split(/[-_]/)[0];
  const isUnd = !code || code === 'und' || code === 'qaa';
  const mapped = !isUnd ? LANG_MAP[code] : undefined;

  // Region hint for BCP-47 tags like pt-BR, es-419, zh-Hant
  let regionSuffix = '';
  if (rawCode.includes('-') || rawCode.includes('_')) {
    const sub = rawCode.split(/[-_]/)[1] || '';
    if (sub === 'br') regionSuffix = ' (BR)';
    else if (sub === '419') regionSuffix = ' (Latin)';
    else if (sub === 'hant' || sub === 'tw' || sub === 'hk') regionSuffix = ' (Geleneksel)';
    else if (sub === 'hans' || sub === 'cn') regionSuffix = ' (Basitleştirilmiş)';
  }

  const baseLang = mapped ? `${mapped}${regionSuffix}` : !isUnd ? code.toUpperCase() : '';
  const cleanName = isMeaningfulTrackName(fallbackName) ? fallbackName!.trim() : '';

  if (cleanName && cleanName.toLowerCase() !== code) {
    if (baseLang) {
      const lowerClean = cleanName.toLowerCase();
      if (lowerClean.includes(baseLang.toLowerCase()) || (mapped && lowerClean.includes(mapped.toLowerCase()))) {
        return cleanName;
      }
      return `${baseLang} (${cleanName})`;
    }
    return cleanName;
  }

  if (baseLang) return baseLang;
  return unknownFallback || 'Orijinal';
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
