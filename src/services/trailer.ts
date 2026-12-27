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
export async function turkishTrailerId(trailer: Trailer | undefined, signal?: AbortSignal): Promise<string | undefined> {
  if (!trailer || !ID.test(trailer.id)) return undefined;
  const watch = youtube + '/watch?v=' + trailer.id;
  if (trailer.turkish) return trailer.id;
  if (!signal) return undefined;
  try {
    const response = await fetch(youtube + '/oembed?format=json&url=' + encodeURIComponent(watch), {
      signal, credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (!response.ok) return undefined;
    const { title } = await response.json();
    if (typeof title !== 'string') return undefined;
    const label = title.replace(/İ/g, 'i').toLowerCase();
    if (/türkçe\s+(?:dublaj|altyaz)|turkish\s+(?:dub|sub)/.test(label)) return trailer.id;
    if (/\bfragman/.test(label) && !/ingilizce|almanca|fransızca|orijinal|english trailer|inceleme|reaksiyon/.test(label)) {
      return trailer.id;
    }
  } catch {
    // Some videos have no public metadata or cannot be queried from a TV.
  }
  return undefined;
}
