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

function detectKind(url: string, group: string, title: string): 'live' | 'movie' | 'series' {
  const lowUrl = url.toLowerCase();
  const lowGroup = group.toLowerCase();

  if (lowUrl.includes('/series/') || /\bS\d{1,2}\s?E\d{1,2}\b/i.test(title)) {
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
  let vodCounter = 1;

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
        id: `m3u-live-${liveCounter}`,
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
        id: `m3u-vod-${vodCounter}`,
        name,
        streamIcon: logo,
        categoryId: catId,
        categoryName: group,
        containerExtension: extractExtension(url),
        year: yearMatch ? yearMatch[1] : undefined,
        streamUrl: url,
      });
      vodCounter++;
    } else {
      if (!seriesCatMap.has(catId)) {
        seriesCatMap.set(catId, { id: catId, name: group });
      }
      const baseTitle = name.replace(/\s+S\d{1,2}\s?E\d{1,2}.*$/i, '').trim() || name;
      const key = `${catId}:${baseTitle.toLowerCase()}`;
      if (!seriesMap.has(key)) {
        seriesMap.set(key, {
          id: `m3u-ser-${seriesMap.size + 1}`,
          name: baseTitle,
          cover: logo,
          categoryId: catId,
          categoryName: group,
          plot: `M3U listeden ayrıştırıldı: ${url}`,
        });
      }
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
