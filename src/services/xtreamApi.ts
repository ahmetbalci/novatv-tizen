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
import { decodeBase64Utf8, normalizeServerUrl, resolveNetworkUrl } from './urlParser';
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
  epg_channel_id?: string;
  category_id?: string | number;
}

interface RawXtreamVod {
  stream_id?: string | number;
  name?: string;
  stream_icon?: string;
  rating?: string | number;
  rating_5based?: number;
  added?: string;
  category_id?: string | number;
  container_extension?: string;
}

interface RawXtreamSeries {
  series_id?: string | number;
  name?: string;
  cover?: string;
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(resolveNetworkUrl(url, useDevProxy), {
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Sunucu yanıtı: HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url: string, useDevProxy: boolean, timeoutMs = 45000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(resolveNetworkUrl(url, useDevProxy), {
      signal: controller.signal,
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

function extractBackdrop(bp?: string[] | string): string | undefined {
  if (!bp) return undefined;
  if (Array.isArray(bp)) return bp.find((item) => typeof item === 'string' && item.startsWith('http'));
  return typeof bp === 'string' && bp.startsWith('http') ? bp : undefined;
}

export async function loadCatalogForAccount(
  account: IptvAccount,
  useDevProxy: boolean
): Promise<CatalogBundle> {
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

      const failedLists = new Set<string>();
      const loadList = async <T>(action: string, label: string): Promise<T[]> => {
        const url = xtreamApiUrl(account, action);
        try {
          return await fetchJson<T[]>(url, useDevProxy).catch(() =>
            // Large lists can be slow, so give the second attempt more time
            fetchJson<T[]>(url, useDevProxy, 60000)
          );
        } catch {
          failedLists.add(label);
          return [];
        }
      };

      const [
        liveCatsRaw,
        liveRaw,
        vodCatsRaw,
        vodRaw,
        seriesCatsRaw,
        seriesRaw,
      ] = await Promise.all([
        loadList<RawXtreamCategory>('get_live_categories', 'Canlı TV'),
        loadList<RawXtreamLive>('get_live_streams', 'Canlı TV'),
        loadList<RawXtreamCategory>('get_vod_categories', 'Filmler'),
        loadList<RawXtreamVod>('get_vod_streams', 'Filmler'),
        loadList<RawXtreamCategory>('get_series_categories', 'Diziler'),
        loadList<RawXtreamSeries>('get_series', 'Diziler'),
      ]);

      if (failedLists.size === 3 && [liveRaw, vodRaw, seriesRaw].every((list) => !list?.length)) {
        throw new Error('Sunucuya bağlanıldı ama kanal, film ve dizi listeleri alınamadı.');
      }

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
            streamIcon: ch.stream_icon || '',
            categoryId: String(ch.category_id ?? ''),
            categoryName: liveCatById.get(String(ch.category_id ?? '')),
            epgChannelId: ch.epg_channel_id || undefined,
          }))
        : [];

      const vodMovies: VodMovie[] = Array.isArray(vodRaw)
        ? vodRaw.map((m, idx) => {
            const name = m.name || `Film ${idx + 1}`;
            const yearMatch = name.match(/\((19\d\d|20\d\d)\)/);
            return {
              id: String(m.stream_id ?? idx + 1),
              name,
              streamIcon: m.stream_icon || '',
              categoryId: String(m.category_id ?? ''),
              categoryName: vodCatById.get(String(m.category_id ?? '')),
              containerExtension: m.container_extension || 'mp4',
              rating: m.rating ? String(m.rating) : undefined,
              year: yearMatch ? yearMatch[1] : undefined,
              added: m.added,
            };
          })
        : [];

      const seriesList: SeriesItem[] = Array.isArray(seriesRaw)
        ? seriesRaw.map((s, idx) => ({
            id: String(s.series_id ?? idx + 1),
            name: s.name || `Dizi ${idx + 1}`,
            cover: s.cover || '',
            backdrop: extractBackdrop(s.backdrop_path),
            categoryId: String(s.category_id ?? ''),
            categoryName: serCatById.get(String(s.category_id ?? '')),
            rating: s.rating ? String(s.rating) : undefined,
            releaseDate: s.releaseDate || s.release_date,
            plot: s.plot,
            cast: s.cast,
            director: s.director,
            genre: s.genre,
            lastModified: s.last_modified,
          }))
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
        failedLists: Array.from(failedLists),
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

export async function fetchVodDetail(
  account: IptvAccount,
  movie: VodMovie,
  useDevProxy: boolean
): Promise<VodMovie> {
  if (account.type !== 'xtream' || !account.serverUrl) return movie;
  try {
    const data = await fetchJson<{
      info?: {
        movie_image?: string;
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
      movie_data?: {
        container_extension?: string;
      };
    }>(xtreamApiUrl(account, 'get_vod_info', { vod_id: movie.id }), useDevProxy, 12000);

    const info = data?.info;
    return {
      ...movie,
      streamIcon: info?.movie_image || movie.streamIcon,
      backdrop: extractBackdrop(info?.backdrop_path) || movie.backdrop,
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

export async function fetchSeriesDetail(
  account: IptvAccount,
  series: SeriesItem,
  useDevProxy: boolean
): Promise<SeriesDetail> {
  if (account.type === 'demo') {
    return getDemoSeriesDetail(series);
  }
  // M3U playlists already contain every episode (also when an Xtream account fell back to M3U)
  if (series.m3uEpisodes) {
    return {
      info: series,
      seasons: Object.keys(series.m3uEpisodes).map(Number).sort((a, b) => a - b),
      episodes: series.m3uEpisodes,
    };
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
    cover: data?.info?.cover || series.cover,
    backdrop: extractBackdrop(data?.info?.backdrop_path) || series.backdrop,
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
        cover: ep.info?.movie_image || mergedInfo.backdrop || mergedInfo.cover,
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
