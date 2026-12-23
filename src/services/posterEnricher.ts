import type { IptvAccount, SeriesItem, VodMovie } from '../types/iptv';
import { fetchSeriesDetail, fetchVodDetail } from './xtreamApi';

const CACHE_KEY = 'novatv_poster_cache_v1';
const MAX_CACHE_ENTRIES = 2500;
const MAX_CONCURRENCY = 4;

interface QueueTask {
  cacheKey: string;
  run: () => Promise<string>;
  resolvers: Array<(url: string) => void>;
}

let memoryCache: Record<string, string> | null = null;
const negativeSet = new Set<string>();
const inFlight = new Map<string, QueueTask>();
const queue: QueueTask[] = [];
let activeCount = 0;

function getCache(): Record<string, string> {
  if (memoryCache) return memoryCache;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    memoryCache = raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    memoryCache = {};
  }
  return memoryCache;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (!memoryCache) return;
    try {
      const entries = Object.entries(memoryCache);
      if (entries.length > MAX_CACHE_ENTRIES) {
        memoryCache = Object.fromEntries(entries.slice(entries.length - MAX_CACHE_ENTRIES));
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify(memoryCache));
    } catch {
      // Ignore storage quota errors
    }
  }, 800);
}

export function getCachedPoster(accountId: string, kind: 'movie' | 'series', id: string): string {
  const key = `${accountId}:${kind}:${id}`;
  return getCache()[key] || '';
}

export function setCachedPoster(
  accountId: string,
  kind: 'movie' | 'series',
  id: string,
  url: string
): void {
  if (!url) return;
  const key = `${accountId}:${kind}:${id}`;
  const cache = getCache();
  if (cache[key] === url) return;
  cache[key] = url;
  negativeSet.delete(key);
  scheduleSave();
}

function pumpQueue() {
  while (activeCount < MAX_CONCURRENCY && queue.length > 0) {
    const task = queue.shift()!;
    activeCount++;
    task
      .run()
      .then((url) => {
        if (url) {
          getCache()[task.cacheKey] = url;
          scheduleSave();
        } else {
          negativeSet.add(task.cacheKey);
        }
        for (const resolve of task.resolvers) resolve(url);
      })
      .catch(() => {
        negativeSet.add(task.cacheKey);
        for (const resolve of task.resolvers) resolve('');
      })
      .finally(() => {
        inFlight.delete(task.cacheKey);
        activeCount--;
        pumpQueue();
      });
  }
}

/**
 * Automatically fetches the real movie_image / cover / backdrop from Xtream's detail API
 * (get_vod_info / get_series_info) when the bulk list returned a missing or broken poster.
 * Rate-limited to max 4 concurrent requests and cached in localStorage.
 */
export function resolvePosterFromDetail(
  account: IptvAccount | undefined,
  useDevProxy: boolean,
  kind: 'movie' | 'series',
  item: VodMovie | SeriesItem
): Promise<string> {
  if (!account || account.type !== 'xtream') {
    return Promise.resolve('');
  }

  const cacheKey = `${account.id}:${kind}:${item.id}`;
  const cached = getCache()[cacheKey];
  if (cached) return Promise.resolve(cached);
  if (negativeSet.has(cacheKey)) return Promise.resolve('');

  const existing = inFlight.get(cacheKey);
  if (existing) {
    return new Promise((resolve) => existing.resolvers.push(resolve));
  }

  return new Promise((resolve) => {
    const task: QueueTask = {
      cacheKey,
      resolvers: [resolve],
      run: async () => {
        if (kind === 'movie') {
          const orig = item as VodMovie;
          const full = await fetchVodDetail(account, orig, useDevProxy);
          if (full.streamIcon && full.streamIcon !== orig.streamIcon) {
            return full.streamIcon;
          }
          if (full.backdrop && full.backdrop !== orig.streamIcon) {
            return full.backdrop;
          }
          return '';
        }
        const origSer = item as SeriesItem;
        const detail = await fetchSeriesDetail(account, origSer, useDevProxy);
        if (detail.info.cover && detail.info.cover !== origSer.cover) {
          return detail.info.cover;
        }
        if (detail.info.backdrop && detail.info.backdrop !== origSer.cover) {
          return detail.info.backdrop;
        }
        return '';
      },
    };
    inFlight.set(cacheKey, task);
    queue.push(task);
    pumpQueue();
  });
}
