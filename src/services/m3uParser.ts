import type {
  Category,
  LiveChannel,
  SeriesItem,
  VodMovie,
} from '../types/iptv';

export interface ParsedM3uCatalog {
  liveCategories: Category[];
  liveChannels: LiveChannel[];
  vodCategories: Category[];
  vodMovies: VodMovie[];
  seriesCategories: Category[];
  seriesList: SeriesItem[];
}

function extractAttr(line: string, attr: string): string {
  const re = new RegExp(`${attr}="([^"]*)"`, 'i');
  const m = line.match(re);
  return m ? m[1].trim() : '';
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9çğıöşü]+/gi, '-')
      .replace(/^-+|-+$/g, '') || 'genel'
  );
}

const EPISODE_PATTERN = /\bS(\d{1,2})\s?E(\d{1,4})\b/i;

function detectKind(url: string, group: string, title: string): 'live' | 'movie' | 'series' {
  const lowUrl = url.toLowerCase();
  const lowGroup = group.toLowerCase();

  if (lowUrl.includes('/series/') || EPISODE_PATTERN.test(title)) {
    return 'series';
  }
  if (
    lowUrl.includes('/movie/') ||
    /\.(mp4|mkv|avi|mov|wmv)(\?|$)/i.test(lowUrl) ||
    /\b(film|movie|vod|sinema|4k film|bluray)\b/i.test(lowGroup)
  ) {
    return 'movie';
  }
  if (/\b(dizi|series|sezon|netflix|blutv|exxen|gain|disney)\b/i.test(lowGroup)) {
    return 'series';
  }
  return 'live';
}

/** 53-bit string hash (cyrb53) */
function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function extractExtension(url: string): string {
  const clean = url.split('?')[0];
  const ext = clean.split('.').pop()?.toLowerCase() || '';
  if (['mp4', 'mkv', 'avi', 'ts', 'm3u8'].includes(ext)) return ext;
  return 'mp4';
}

export function parseM3uPlaylist(content: string): ParsedM3uCatalog {
  const lines = content.split(/\r?\n/);

  const liveCatMap = new Map<string, Category>();
  const vodCatMap = new Map<string, Category>();
  const seriesCatMap = new Map<string, Category>();

  const liveChannels: LiveChannel[] = [];
  const vodMovies: VodMovie[] = [];
  const seriesMap = new Map<string, SeriesItem>();

  let currentMeta: {
    name: string;
    logo: string;
    group: string;
    epgId: string;
  } | null = null;

  let liveCounter = 1;

  // Favorites and progress are stored by id, so ids must survive changes in the playlist order.
  // Only the file name of the URL is used: the rest contains the password, which may change.
  const usedIds = new Map<string, number>();
  const stableId = (prefix: string, name: string, url: string): string => {
    const fileName = url.split('?')[0].split('/').pop() || '';
    const id = `${prefix}-${hashText(`${name}|${fileName}`)}`;
    const count = (usedIds.get(id) || 0) + 1;
    usedIds.set(id, count);
    return count === 1 ? id : `${id}-${count}`;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const logo = extractAttr(line, 'tvg-logo');
      const group = extractAttr(line, 'group-title') || 'Genel';
      const epgId = extractAttr(line, 'tvg-id');
      const commaIdx = line.lastIndexOf(',');
      const titleFromComma = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '';
      const name = titleFromComma || extractAttr(line, 'tvg-name') || 'İsimsiz Yayın';
      currentMeta = { name, logo, group, epgId };
      continue;
    }

    if (line.startsWith('#') || !currentMeta) continue;

    const url = line;
    const { name, logo, group, epgId } = currentMeta;
    currentMeta = null;

    const kind = detectKind(url, group, name);
    const catId = `m3u-${kind}-${slugify(group)}`;

    if (kind === 'live') {
      if (!liveCatMap.has(catId)) {
        liveCatMap.set(catId, { id: catId, name: group });
      }
      liveChannels.push({
        id: stableId('m3u-live', name, url),
        num: liveCounter,
        name,
        streamIcon: logo,
        categoryId: catId,
        categoryName: group,
        epgChannelId: epgId || undefined,
        streamUrl: url,
      });
      liveCounter++;
    } else if (kind === 'movie') {
      if (!vodCatMap.has(catId)) {
        vodCatMap.set(catId, { id: catId, name: group });
      }
      const yearMatch = name.match(/\((19\d\d|20\d\d)\)/);
      vodMovies.push({
        id: stableId('m3u-vod', name, url),
        name,
        streamIcon: logo,
        categoryId: catId,
        categoryName: group,
        containerExtension: extractExtension(url),
        year: yearMatch ? yearMatch[1] : undefined,
        streamUrl: url,
      });
    } else {
      if (!seriesCatMap.has(catId)) {
        seriesCatMap.set(catId, { id: catId, name: group });
      }
      const match = name.match(EPISODE_PATTERN);
      const baseTitle =
        (match ? name.slice(0, match.index).replace(/[\s\-–|:.]+$/, '') : name) || name;
      const key = `${catId}:${baseTitle.toLowerCase()}`;
      let series = seriesMap.get(key);
      if (!series) {
        series = {
          id: `m3u-ser-${hashText(key)}`,
          name: baseTitle,
          cover: logo,
          categoryId: catId,
          categoryName: group,
          m3uEpisodes: {},
        };
        seriesMap.set(key, series);
      }

      const seasonNum = match ? Number(match[1]) : 1;
      const seasons = series.m3uEpisodes!;
      const season = (seasons[seasonNum] ??= []);
      const episodeNum = match ? Number(match[2]) : season.length + 1;
      // The same episode can be listed more than once (e.g. mirrors); keep the first one
      if (!season.some((ep) => ep.episodeNum === episodeNum)) {
        const episodeTitle = match
          ? name.slice(match.index! + match[0].length).replace(/^[\s\-–|:.]+/, '')
          : name;
        season.push({
          id: `${series.id}-s${seasonNum}e${episodeNum}`,
          episodeNum,
          seasonNum,
          title: episodeTitle || `Bölüm ${episodeNum}`,
          containerExtension: extractExtension(url),
          cover: logo || undefined,
          streamUrl: url,
        });
      }
    }
  }

  for (const series of seriesMap.values()) {
    for (const season of Object.values(series.m3uEpisodes!)) {
      season.sort((a, b) => a.episodeNum - b.episodeNum);
    }
  }

  return {
    liveCategories: Array.from(liveCatMap.values()),
    liveChannels,
    vodCategories: Array.from(vodCatMap.values()),
    vodMovies,
    seriesCategories: Array.from(seriesCatMap.values()),
    seriesList: Array.from(seriesMap.values()),
  };
}
