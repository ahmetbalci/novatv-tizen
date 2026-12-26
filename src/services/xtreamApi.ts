import { readTrailer, type TrailerFields } from './trailer';
import type {
  CatalogBundle,
  Category,
  EpgEntry,
  IptvAccount,
  LiveChannel,
  SeriesDetail,
  SeriesEpisode,
  SeriesItem,
  VodMovie,
  XtreamAuthInfo,
} from '../types/iptv';
import {
  decodeBase64Utf8,
  normalizeImageUrl,
  normalizeServerUrl,
  resolveNetworkUrl,
} from './urlParser';
import { parseM3uPlaylist } from './m3uParser';
import { getDemoCatalog, getDemoSeriesDetail } from './demoData';

interface RawXtreamCategory {
  category_id: string | number;
  category_name: string;
  parent_id?: number;
}

interface RawXtreamLive {
  num?: number;
  name?: string;
  stream_id?: string | number;
  stream_icon?: string;
  logo?: string;
  tvg_logo?: string;
  icon?: string;
  epg_channel_id?: string;
  category_id?: string | number;
}

interface RawXtreamVod extends TrailerFields {
  stream_id?: string | number;
  name?: string;
  stream_icon?: string;
  cover?: string;
  movie_image?: string;
  poster?: string;
  backdrop_path?: string[] | string;
  rating?: string | number;
  rating_5based?: number;
  added?: string | number;
  year?: string | number;
  releaseDate?: string;
  release_date?: string;
  releasedate?: string;
  category_id?: string | number;
  container_extension?: string;
}

interface RawXtreamSeries extends TrailerFields {
  series_id?: string | number;
  name?: string;
  cover?: string;
  cover_big?: string;
  stream_icon?: string;
  poster?: string;
  plot?: string;
  cast?: string;
  director?: string;
  genre?: string;
  releaseDate?: string;
  release_date?: string;
  last_modified?: string;
  rating?: string | number;
  backdrop_path?: string[] | string;
  category_id?: string | number;
}

async function fetchJson<T>(url: string, useDevProxy: boolean, timeoutMs = 25000): Promise<T> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await fetch(resolveNetworkUrl(url, useDevProxy), {
      signal: controller ? controller.signal : undefined,
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`Sunucu yanıtı: HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithRetry<T>(
  url: string,
  useDevProxy: boolean,
  timeoutMs = 45000,
  attempts = 3
): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetchJson<T>(url, useDevProxy, timeoutMs);
    } catch (err) {
      lastErr = err;
      if (i + 1 < attempts) {
        await new Promise((r) => setTimeout(r, 900 * (i + 1)));
      }
    }
  }
  throw lastErr;
}

async function fetchText(url: string, useDevProxy: boolean, timeoutMs = 45000): Promise<string> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await fetch(resolveNetworkUrl(url, useDevProxy), {
      signal: controller ? controller.signal : undefined,
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`M3U indirilemedi: HTTP ${res.status}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function xtreamApiUrl(account: IptvAccount, action?: string, extraParams?: Record<string, string>): string {
  const base = normalizeServerUrl(account.serverUrl || '');
  const params = new URLSearchParams({
    username: account.username || '',
    password: account.password || '',
  });
  if (action) params.set('action', action);
  if (extraParams) {
    for (const [k, v] of Object.entries(extraParams)) {
      params.set(k, v);
    }
  }
  return `${base}/player_api.php?${params.toString()}`;
}

export function buildLiveStreamUrls(
  account: IptvAccount,
  channel: LiveChannel,
  preferredFormat: 'auto' | 'ts' | 'm3u8',
  isTizen: boolean
): { primary: string; fallback?: string } {
  if (channel.streamUrl) {
    return { primary: channel.streamUrl, fallback: channel.fallbackUrl };
  }
  const base = normalizeServerUrl(account.serverUrl || '');
  const u = encodeURIComponent(account.username || '');
  const p = encodeURIComponent(account.password || '');
  const tsUrl = `${base}/live/${u}/${p}/${channel.id}.ts`;
  const hlsUrl = `${base}/live/${u}/${p}/${channel.id}.m3u8`;

  const resolvedFmt =
    preferredFormat === 'auto'
      ? isTizen
        ? account.preferredLiveFormat || 'ts'
        : 'm3u8'
      : preferredFormat;

  return resolvedFmt === 'ts'
    ? { primary: tsUrl, fallback: hlsUrl }
    : { primary: hlsUrl, fallback: tsUrl };
}

export function buildVodStreamUrl(account: IptvAccount, movie: VodMovie): string {
  if (movie.streamUrl) return movie.streamUrl;
  const base = normalizeServerUrl(account.serverUrl || '');
  const u = encodeURIComponent(account.username || '');
  const p = encodeURIComponent(account.password || '');
  const ext = movie.containerExtension || 'mp4';
  return `${base}/movie/${u}/${p}/${movie.id}.${ext}`;
}

export function buildSeriesEpisodeStreamUrl(account: IptvAccount, ep: SeriesEpisode): string {
  if (ep.streamUrl) return ep.streamUrl;
  const base = normalizeServerUrl(account.serverUrl || '');
  const u = encodeURIComponent(account.username || '');
  const p = encodeURIComponent(account.password || '');
  const ext = ep.containerExtension || 'mp4';
  return `${base}/series/${u}/${p}/${ep.id}.${ext}`;
}

function mapCategories(raw: RawXtreamCategory[] | unknown): Category[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((c) => ({
    id: String(c.category_id),
    name: c.category_name || 'Genel',
    parentId: c.parent_id,
  }));
}

function extractBackdrop(bp?: string[] | string, serverBaseUrl?: string): string | undefined {
  if (!bp) return undefined;
  if (Array.isArray(bp)) {
    const found = bp.find((item) => typeof item === 'string' && item.trim().length > 4);
    return found ? normalizeImageUrl(found, serverBaseUrl, 'backdrop') : undefined;
  }
  return typeof bp === 'string' && bp.trim().length > 4
    ? normalizeImageUrl(bp, serverBaseUrl, 'backdrop')
    : undefined;
}

function parseTimestamp(raw?: string | number): number {
  if (raw === undefined || raw === null || raw === '') return 0;
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) return num;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

function parseRatingNum(rating?: string | number, rating5?: number): { str?: string; num: number } {
  const n = Number(rating);
  if (Number.isFinite(n) && n > 0) {
    return { str: n.toFixed(1), num: n };
  }
  if (rating5 && Number.isFinite(rating5) && rating5 > 0) {
    const scaled = rating5 * 2;
    return { str: scaled.toFixed(1), num: scaled };
  }
  return { str: undefined, num: 0 };
}

const RE_PAREN_YEAR_API = /[(\[]\s*(19\d\d|20\d\d)\s*[)\]]/g;
const RE_ALL_YEAR_API = /\b(19\d\d|20\d\d)\b/g;
const MAX_VALID_YEAR_API = new Date().getFullYear() + 1;

function extractYearFromText(text?: string): string | undefined {
  if (!text) return undefined;
  let lastYear = 0;
  let m: RegExpExecArray | null;

  // 1) Prefer explicit year in parentheses or brackets, e.g. "1917 (2019)" -> "2019"
  RE_PAREN_YEAR_API.lastIndex = 0;
  while ((m = RE_PAREN_YEAR_API.exec(text)) !== null) {
    const y = Number(m[1]);
    if (y >= 1900 && y <= MAX_VALID_YEAR_API) lastYear = y;
  }
  if (lastYear > 0) return String(lastYear);

  // 2) ISO date at start e.g. "2026-05-14"
  const isoMatch = /^(19\d\d|20\d\d)(?:[-/.]\d{1,2})?/.exec(text);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    if (y >= 1900 && y <= MAX_VALID_YEAR_API) return String(y);
  }

  // 3) Fallback: last standalone valid year in text
  RE_ALL_YEAR_API.lastIndex = 0;
  while ((m = RE_ALL_YEAR_API.exec(text)) !== null) {
    const y = Number(m[1]);
    if (y >= 1900 && y <= MAX_VALID_YEAR_API) lastYear = y;
  }
  return lastYear > 0 ? String(lastYear) : undefined;
}

export async function loadCatalogForAccount(
  account: IptvAccount,
  useDevProxy: boolean
): Promise<CatalogBundle> {
  vodDetails.clear(account);
  seriesDetails.clear(account);
  if (account.type === 'demo') {
    return getDemoCatalog();
  }

  if (account.type === 'xtream' && account.serverUrl && account.username && account.password) {
    try {
      const authRaw = await fetchJson<{
        user_info?: {
          auth?: number | string;
          status?: string;
          exp_date?: string;
          active_cons?: string;
          max_connections?: string;
        };
        server_info?: {
          url?: string;
          server_protocol?: string;
          timezone?: string;
        };
      }>(xtreamApiUrl(account), useDevProxy, 15000);

      if (authRaw?.user_info && String(authRaw.user_info.auth) === '0') {
        throw new Error('Kullanıcı adı veya şifre geçersiz (Xtream auth=0).');
      }

      const authInfo: XtreamAuthInfo = {
        status: authRaw?.user_info?.status || 'Active',
        expDate: authRaw?.user_info?.exp_date,
        activeCons: authRaw?.user_info?.active_cons,
        maxConnections: authRaw?.user_info?.max_connections,
        serverProtocol: authRaw?.server_info?.server_protocol,
        serverUrl: authRaw?.server_info?.url,
        timezone: authRaw?.server_info?.timezone,
      };

      // Wave 1: Lightweight category lists (tiny payloads) with automatic retry
      const [liveCatsRaw, vodCatsRaw, seriesCatsRaw] = await Promise.all([
        fetchJsonWithRetry<RawXtreamCategory[]>(
          xtreamApiUrl(account, 'get_live_categories'),
          useDevProxy,
          20000,
          3
        ).catch(() => []),
        fetchJsonWithRetry<RawXtreamCategory[]>(
          xtreamApiUrl(account, 'get_vod_categories'),
          useDevProxy,
          20000,
          3
        ).catch(() => []),
        fetchJsonWithRetry<RawXtreamCategory[]>(
          xtreamApiUrl(account, 'get_series_categories'),
          useDevProxy,
          20000,
          3
        ).catch(() => []),
      ]);

      // Wave 2: Large stream lists loaded gently (max 2 concurrent) with 45s timeout + retry
      // so strict IPTV rate-limiters / max_connections=1 servers never drop Live TV or Series to 0!
      const [liveRaw, seriesRaw] = await Promise.all([
        fetchJsonWithRetry<RawXtreamLive[]>(
          xtreamApiUrl(account, 'get_live_streams'),
          useDevProxy,
          45000,
          3
        ).catch(() => []),
        fetchJsonWithRetry<RawXtreamSeries[]>(
          xtreamApiUrl(account, 'get_series'),
          useDevProxy,
          45000,
          3
        ).catch(() => []),
      ]);

      const vodRaw = await fetchJsonWithRetry<RawXtreamVod[]>(
        xtreamApiUrl(account, 'get_vod_streams'),
        useDevProxy,
        55000,
        3
      ).catch(() => []);

      const liveCategories = mapCategories(liveCatsRaw);
      const vodCategories = mapCategories(vodCatsRaw);
      const seriesCategories = mapCategories(seriesCatsRaw);

      const liveCatById = new Map(liveCategories.map((c) => [c.id, c.name]));
      const vodCatById = new Map(vodCategories.map((c) => [c.id, c.name]));
      const serCatById = new Map(seriesCategories.map((c) => [c.id, c.name]));

      const liveChannels: LiveChannel[] = Array.isArray(liveRaw)
        ? liveRaw.map((ch, idx) => ({
            id: String(ch.stream_id ?? idx + 1),
            num: Number(ch.num ?? idx + 1),
            name: ch.name || `Kanal ${idx + 1}`,
            streamIcon: normalizeImageUrl(
              ch.stream_icon || ch.logo || ch.tvg_logo || ch.icon,
              account.serverUrl,
              'logo'
            ),
            categoryId: String(ch.category_id ?? ''),
            categoryName: liveCatById.get(String(ch.category_id ?? '')),
            epgChannelId: ch.epg_channel_id || undefined,
          }))
        : [];

      const vodMovies: VodMovie[] = Array.isArray(vodRaw)
        ? vodRaw.map((m, idx) => {
            const name = m.name || `Film ${idx + 1}`;
            const rel = m.releaseDate || m.release_date || m.releasedate;
            const year =
              extractYearFromText(String(m.year || '')) ||
              extractYearFromText(rel) ||
              extractYearFromText(name);
            const ratingParsed = parseRatingNum(m.rating, m.rating_5based);
            const backdrop = extractBackdrop(m.backdrop_path, account.serverUrl);
            return {
              id: String(m.stream_id ?? idx + 1),
              name,
              trailer: readTrailer(m),
              streamIcon:
                normalizeImageUrl(
                  m.stream_icon || m.movie_image || m.cover || m.poster,
                  account.serverUrl,
                  'poster'
                ) ||
                backdrop ||
                '',
              backdrop,
              categoryId: String(m.category_id ?? ''),
              categoryName: vodCatById.get(String(m.category_id ?? '')),
              containerExtension: m.container_extension || 'mp4',
              rating: ratingParsed.str,
              ratingNum: ratingParsed.num,
              releaseDate: rel,
              year,
              added: m.added !== undefined ? String(m.added) : undefined,
              addedTimestamp: parseTimestamp(m.added),
              tmdbId:
                (m as unknown as { tmdb?: string | number; tmdb_id?: string | number }).tmdb
                  ? String((m as unknown as { tmdb?: string | number }).tmdb)
                  : (m as unknown as { tmdb_id?: string | number }).tmdb_id
                    ? String((m as unknown as { tmdb_id?: string | number }).tmdb_id)
                    : undefined,
            };
          })
        : [];

      const seriesList: SeriesItem[] = Array.isArray(seriesRaw)
        ? seriesRaw.map((s, idx) => {
            const name = s.name || `Dizi ${idx + 1}`;
            const rel = s.releaseDate || s.release_date;
            const year = extractYearFromText(rel) || extractYearFromText(name);
            const ratingParsed = parseRatingNum(s.rating);
            const backdrop = extractBackdrop(s.backdrop_path, account.serverUrl);
            return {
              id: String(s.series_id ?? idx + 1),
              name,
              trailer: readTrailer(s),
              cover:
                normalizeImageUrl(
                  s.cover || s.cover_big || s.stream_icon || s.poster,
                  account.serverUrl,
                  'poster'
                ) ||
                backdrop ||
                '',
              backdrop,
              categoryId: String(s.category_id ?? ''),
              categoryName: serCatById.get(String(s.category_id ?? '')),
              rating: ratingParsed.str,
              ratingNum: ratingParsed.num,
              releaseDate: rel,
              year,
              plot: s.plot,
              cast: s.cast,
              director: s.director,
              genre: s.genre,
              lastModified: s.last_modified,
              addedTimestamp: parseTimestamp(s.last_modified) || parseTimestamp(rel),
              tmdbId:
                (s as unknown as { tmdb?: string | number; tmdb_id?: string | number }).tmdb
                  ? String((s as unknown as { tmdb?: string | number }).tmdb)
                  : (s as unknown as { tmdb_id?: string | number }).tmdb_id
                    ? String((s as unknown as { tmdb_id?: string | number }).tmdb_id)
                    : undefined,
            };
          })
        : [];

      return {
        liveCategories,
        liveChannels,
        vodCategories,
        vodMovies,
        seriesCategories,
        seriesList,
        authInfo,
        sourceMode: 'xtream',
      };
    } catch (xtreamErr) {
      // If Xtream API fails and an M3U URL exists, fall back automatically to M3U Plus parsing!
      if (account.m3uUrl) {
        const text = await fetchText(account.m3uUrl, useDevProxy);
        if (text.includes('#EXTM3U')) {
          const parsed = parseM3uPlaylist(text);
          return {
            ...parsed,
            sourceMode: 'm3u',
          };
        }
      }
      throw xtreamErr;
    }
  }

  if (account.m3uUrl) {
    const text = await fetchText(account.m3uUrl, useDevProxy);
    const parsed = parseM3uPlaylist(text);
    return {
      ...parsed,
      sourceMode: 'm3u',
    };
  }

  throw new Error('Geçerli bir Xtream Codes veya M3U bağlantısı bulunamadı.');
}

// Reuse details across poster recovery, the phone and the TV. Entries are
// scoped to the account object and discarded on refresh. Failed requests retry.
function detailCache<T extends VodMovie | SeriesItem, R>(
  request: (account: IptvAccount, item: T, proxy: boolean) => Promise<R>,
  capacity: number,
  usable: (result: R, item: T) => boolean
) {
  type Entry = { expires: number; promise: Promise<R> };
  const byAccount = new WeakMap<IptvAccount, Map<string, Entry>>();
  function fetch(account: IptvAccount, item: T, proxy: boolean): Promise<R> {
    let entries = byAccount.get(account);
    if (!entries) {
      entries = new Map();
      byAccount.set(account, entries);
    }
    const key = `${proxy}:${item.id}`;
    const cached = entries.get(key);
    if (cached && cached.expires > Date.now()) return cached.promise;
    entries.delete(key);
    if (entries.size >= capacity) entries.delete(entries.keys().next().value!);
    const promise = request(account, item, proxy);
    const entry = { expires: Date.now() + 10 * 60_000, promise };
    entries.set(key, entry);
    const discard = () => {
      if (entries.get(key) === entry) entries.delete(key);
    };
    promise.then(result => { if (!usable(result, item)) discard(); }, discard);
    return promise;
  }
  return { fetch, clear: (account: IptvAccount) => byAccount.delete(account) };
}

const vodDetails = detailCache(requestVodDetail, 80, (result, item) => result !== item);
const seriesDetails = detailCache(requestSeriesDetail, 8, result => result.seasons.length > 0);
export const fetchVodDetail = vodDetails.fetch;
export const fetchSeriesDetail = seriesDetails.fetch;

async function requestVodDetail(
  account: IptvAccount,
  movie: VodMovie,
  useDevProxy: boolean
): Promise<VodMovie> {
  if (account.type !== 'xtream' || !account.serverUrl) return movie;
  try {
    const data = await fetchJson<{
      info?: TrailerFields & {
        movie_image?: string;
        cover_big?: string;
        poster?: string;
        backdrop_path?: string[] | string;
        plot?: string;
        description?: string;
        cast?: string;
        actors?: string;
        director?: string;
        genre?: string;
        duration?: string;
        releasedate?: string;
        rating?: string | number;
      };
      movie_data?: TrailerFields & {
        container_extension?: string;
      };
    }>(xtreamApiUrl(account, 'get_vod_info', { vod_id: movie.id }), useDevProxy, 12000);

    const info = data?.info;
    return {
      ...movie,
      trailer: readTrailer(info, readTrailer(data?.movie_data, movie.trailer)),
      streamIcon:
        normalizeImageUrl(
          info?.movie_image || info?.cover_big || info?.poster,
          account.serverUrl,
          'poster'
        ) || movie.streamIcon,
      backdrop: extractBackdrop(info?.backdrop_path, account.serverUrl) || movie.backdrop,
      plot: info?.plot || info?.description || movie.plot,
      cast: info?.cast || info?.actors || movie.cast,
      director: info?.director || movie.director,
      genre: info?.genre || movie.genre,
      duration: info?.duration || movie.duration,
      year: info?.releasedate?.slice(0, 4) || movie.year,
      rating: info?.rating ? String(info.rating) : movie.rating,
      containerExtension: data?.movie_data?.container_extension || movie.containerExtension,
    };
  } catch {
    return movie;
  }
}

async function requestSeriesDetail(
  account: IptvAccount,
  series: SeriesItem,
  useDevProxy: boolean
): Promise<SeriesDetail> {
  if (account.type === 'demo') {
    return getDemoSeriesDetail(series);
  }
  if (account.type !== 'xtream' || !account.serverUrl) {
    return { info: series, seasons: [], episodes: {} };
  }

  const data = await fetchJson<{
    info?: RawXtreamSeries;
    episodes?: Record<
      string,
      Array<{
        id?: string | number;
        episode_num?: number | string;
        season?: number | string;
        title?: string;
        container_extension?: string;
        info?: {
          plot?: string;
          duration?: string;
          duration_secs?: number;
          movie_image?: string;
          rating?: string | number;
        };
      }>
    >;
  }>(xtreamApiUrl(account, 'get_series_info', { series_id: series.id }), useDevProxy, 15000);

  const mergedInfo: SeriesItem = {
    ...series,
    trailer: readTrailer(data?.info, series.trailer),
    cover: normalizeImageUrl(data?.info?.cover, account.serverUrl, 'poster') || series.cover,
    backdrop: extractBackdrop(data?.info?.backdrop_path, account.serverUrl) || series.backdrop,
    plot: data?.info?.plot || series.plot,
    cast: data?.info?.cast || series.cast,
    director: data?.info?.director || series.director,
    genre: data?.info?.genre || series.genre,
    releaseDate: data?.info?.releaseDate || data?.info?.release_date || series.releaseDate,
    rating: data?.info?.rating ? String(data.info.rating) : series.rating,
  };

  const episodes: Record<number, SeriesEpisode[]> = {};
  const seasonNums: number[] = [];

  if (data?.episodes && typeof data.episodes === 'object') {
    for (const [seasonKey, rawList] of Object.entries(data.episodes)) {
      if (!Array.isArray(rawList) || rawList.length === 0) continue;
      const sNum = Number(seasonKey) || 1;
      seasonNums.push(sNum);
      episodes[sNum] = rawList.map((ep, idx) => ({
        id: String(ep.id ?? `${sNum}-${idx + 1}`),
        episodeNum: Number(ep.episode_num ?? idx + 1),
        seasonNum: Number(ep.season ?? sNum),
        title: ep.title || `${sNum}. Sezon ${idx + 1}. Bölüm`,
        containerExtension: ep.container_extension || 'mp4',
        plot: ep.info?.plot,
        duration: ep.info?.duration,
        durationSecs: ep.info?.duration_secs,
        cover:
          normalizeImageUrl(ep.info?.movie_image, account.serverUrl, 'backdrop') ||
          mergedInfo.backdrop ||
          mergedInfo.cover,
        rating: ep.info?.rating ? String(ep.info.rating) : undefined,
      }));
    }
  }

  seasonNums.sort((a, b) => a - b);

  return {
    info: mergedInfo,
    seasons: seasonNums,
    episodes,
  };
}

export async function fetchShortEpg(
  account: IptvAccount,
  streamId: string,
  useDevProxy: boolean,
  limit = 6
): Promise<EpgEntry[]> {
  if (account.type === 'demo') {
    const now = Math.floor(Date.now() / 1000);
    return [
      {
        id: 'demo-epg-1',
        title: 'Şu An Yayında — Canlı Yayın Akışı',
        description: '4K HDR / Dolby Digital 5.1 canlı yayın önizlemesi.',
        start: 'Şimdi',
        end: '+1s',
        startTimestamp: now - 1200,
        stopTimestamp: now + 2400,
      },
      {
        id: 'demo-epg-2',
        title: 'Sonraki Program — Gece Bülteni & Sinema',
        description: 'Günün öne çıkan gelişmeleri ve özel yapımlar.',
        start: '+1s',
        end: '+2s',
        startTimestamp: now + 2400,
        stopTimestamp: now + 6000,
      },
    ];
  }

  if (account.type !== 'xtream' || !account.serverUrl) return [];

  try {
    const data = await fetchJson<{
      epg_listings?: Array<{
        id?: string;
        title?: string;
        description?: string;
        start?: string;
        end?: string;
        start_timestamp?: string | number;
        stop_timestamp?: string | number;
      }>;
    }>(
      xtreamApiUrl(account, 'get_short_epg', {
        stream_id: streamId,
        limit: String(limit),
      }),
      useDevProxy,
      8000
    );

    if (!Array.isArray(data?.epg_listings)) return [];

    return data.epg_listings.map((item, idx) => ({
      id: item.id || `${streamId}-${idx}`,
      title: decodeBase64Utf8(item.title),
      description: decodeBase64Utf8(item.description),
      start: item.start || '',
      end: item.end || '',
      startTimestamp: Number(item.start_timestamp || 0),
      stopTimestamp: Number(item.stop_timestamp || 0),
    }));
  } catch {
    return [];
  }
}
