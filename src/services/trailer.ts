export interface Trailer {
  id: string;
  turkish: boolean;
}

export interface TrailerFields {
  youtube_trailer?: string;
  youtube_trailer_tr?: string;
  youtube_trailer_language?: string;
  trailer_language?: string;
  trailer?: string;
}

const ID = /^[\w-]{11}$/;

// Never launch an arbitrary URL from a playlist. Only a video ID survives.
function videoId(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const raw = value.trim();
  if (ID.test(raw)) return raw;
  if (!/^(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)\//i.test(raw)) return;
  try {
    const url = new URL(/^https?:/i.test(raw) ? raw : 'https://' + raw);
    const path = url.pathname.split('/');
    const id = /^(?:www\.)?youtu\.be$/.test(url.hostname) ? path[1]
      : path[1] === 'watch' ? url.searchParams.get('v')
      : /^(embed|shorts|live|v)$/.test(path[1]) ? path[2] : null;
    return id && ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

export function readTrailer(data?: TrailerFields, fallback?: Trailer): Trailer | undefined {
  if (!data) return fallback;
  const local = videoId(data.youtube_trailer_tr);
  if (local) return { id: local, turkish: true };
  if (fallback?.turkish) return fallback;
  const id = videoId(data.youtube_trailer) || videoId(data.trailer);
  if (!id) return fallback;
  const lang = String(data.youtube_trailer_language || data.trailer_language || '').trim();
  return { id, turkish: /^(tr(?:[-_]tr)?|tur|türkçe|turkish)$/i.test(lang) };
}

const youtube = 'https://www.youtube.com';
export function trailerSearch(name: string, year: string | undefined, series: boolean): string {
  const title = name
    .replace(/https?:\/\/\S+|(?:username|password|token)=[^\s]+/gi, '')
    .replace(/^\s*(?:TR|TÜRKÇE|VOD|4K|HD|FHD)\s*[:|]\s*/i, '')
    .replace(/\b(?:2160p|1080p|720p|4k|uhd|hdr|hd|fhd|dual|blu-?ray|webrip|web-dl)\b/gi, '')
    .replace(/türkçe\s+(?:dublaj|altyazılı)/gi, '')
    .replace(/\[\s*\]|\(\s*\)|\s*[-|]+\s*$/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 140);
  const date = year && /^(19|20)\d\d$/.test(year) && !title.includes(year) ? year : '';
  const query = [title, date, series ? 'dizi' : 'film', 'Türkçe resmi fragman'].filter(Boolean).join(' ');
  return youtube + '/results?' + new URLSearchParams({ search_query: query, hl: 'tr', gl: 'TR' });
}

// Only look up a trailer after the viewer presses the button. A Turkish
// movie title or a Turkish interface alone does not establish video language.
export async function trailerLink(trailer: Trailer | undefined, search: string, signal?: AbortSignal): Promise<string> {
  if (!trailer || !ID.test(trailer.id)) return search;
  const watch = youtube + '/watch?v=' + trailer.id;
  const localized = watch + '&hl=tr&gl=TR';
  if (trailer.turkish) return localized;
  if (!signal) return search;
  try {
    const response = await fetch(youtube + '/oembed?format=json&url=' + encodeURIComponent(watch), {
      signal, credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (!response.ok) return search;
    const { title } = await response.json();
    if (typeof title !== 'string') return search;
    const label = title.replace(/İ/g, 'i').toLowerCase();
    if (/türkçe\s+(?:dublaj|altyaz)|turkish\s+(?:dub|sub)/.test(label)) return localized;
    if (/\bfragman/.test(label) && !/ingilizce|almanca|fransızca|orijinal|english trailer|inceleme|reaksiyon/.test(label)) {
      return localized;
    }
  } catch {
    // Some videos have no public metadata or cannot be queried from a TV.
  }
  return search;
}

interface TizenViewApi {
  ApplicationControl: new (operation: string, uri: string) => unknown;
  application: {
    launchAppControl(control: unknown, appId: null, success: () => void, error: () => void): void;
  };
}

export function openYouTube(url: string, onFailure: () => void) {
  const tizen = window.tizen as TizenViewApi | undefined;
  try {
    if (tizen?.application?.launchAppControl && tizen.ApplicationControl) {
      const view = new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/view', url);
      tizen.application.launchAppControl(view, null, () => {}, onFailure);
      return;
    }
    const tab = window.open(url, '_blank');
    if (tab) {
      tab.opener = null;
      return;
    }
  } catch {
    // If no handler exists, let the viewer scan the QR code instead.
  }
  onFailure();
}
