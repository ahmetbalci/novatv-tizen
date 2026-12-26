import type { CatalogBundle, SeriesItem, VodMovie } from '../types/iptv';

export interface ActorCredit {
  labelTr: string;
  labelEn: string;
  aliases: string[];
  tmdbId: string;
  year: string;
}

export interface ActorProfile {
  name: string;
  qid?: string;
  photoUrl?: string;
  bio?: string;
  credits: ActorCredit[];
  fetchedAt: number;
}

export interface ActorCatalogMatches {
  movies: VodMovie[];
  series: SeriesItem[];
}

const ACTOR_CACHE_KEY = 'novatv_actor_cache_v1';
const CAST_CACHE_KEY = 'novatv_movie_cast_v1';
const ACTOR_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_ACTOR_CACHE = 120;
const MAX_CAST_CACHE = 1500;

let actorMemCache: Record<string, ActorProfile> | null = null;
let castMemCache: Record<string, string> | null = null;
const portraitInFlight = new Map<string, Promise<string>>();
const profileInFlight = new Map<string, Promise<ActorProfile>>();

function loadActorCache(): Record<string, ActorProfile> {
  if (actorMemCache) return actorMemCache;
  try {
    const raw = localStorage.getItem(ACTOR_CACHE_KEY);
    actorMemCache = raw ? (JSON.parse(raw) as Record<string, ActorProfile>) : {};
  } catch {
    actorMemCache = {};
  }
  return actorMemCache;
}

function saveActorCache(): void {
  if (!actorMemCache) return;
  try {
    const entries = Object.entries(actorMemCache);
    if (entries.length > MAX_ACTOR_CACHE) {
      entries.sort((a, b) => (b[1].fetchedAt || 0) - (a[1].fetchedAt || 0));
      actorMemCache = Object.fromEntries(entries.slice(0, MAX_ACTOR_CACHE));
    }
    localStorage.setItem(ACTOR_CACHE_KEY, JSON.stringify(actorMemCache));
  } catch {
    // Ignore storage quota errors
  }
}

function loadCastCache(): Record<string, string> {
  if (castMemCache) return castMemCache;
  try {
    const raw = localStorage.getItem(CAST_CACHE_KEY);
    castMemCache = raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    castMemCache = {};
  }
  return castMemCache;
}

export function rememberMovieCast(movieId: string, cast?: string): void {
  if (!movieId || !cast || !cast.trim()) return;
  const cache = loadCastCache();
  if (cache[movieId] === cast.trim()) return;
  cache[movieId] = cast.trim();
  try {
    const entries = Object.entries(cache);
    if (entries.length > MAX_CAST_CACHE) {
      castMemCache = Object.fromEntries(entries.slice(entries.length - MAX_CAST_CACHE));
    }
    localStorage.setItem(CAST_CACHE_KEY, JSON.stringify(castMemCache));
  } catch {
    // Ignore quota errors
  }
}

export function parseCastNames(rawCast?: string, maxCount = 14): string[] {
  if (!rawCast) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of rawCast.split(/[,;/\n]+/)) {
    const clean = part
      .replace(/\([^)]*\)/g, '')
      .replace(/\[[^\]]*\]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length < 2 || clean.length > 60) continue;
    const key = clean.toLocaleLowerCase('tr-TR');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxCount) break;
  }
  return out;
}

export function getActorInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[words.length - 1][0]}`.toLocaleUpperCase('tr-TR');
  }
  return (words[0] || '?').slice(0, 2).toLocaleUpperCase('tr-TR');
}

/**
 * Strips IPTV prefixes/tags (TR:, 4K, UHD, FHD, 1080p, Dublaj, Altyazılı, (2024)...)
 * and folds Turkish/Latin diacritics for rock-solid title matching.
 */
export function normalizeMediaTitle(raw: string): string {
  if (!raw) return '';
  let s = raw
    .replace(/^(TR|EN|US|UK|DE|FR|NL|VIP|TR-EN|4K|UHD|FHD|HD|RAW|HEVC)\s*[:|\-•>►]+\s*/gi, '')
    .replace(/[(\[]\s*(19\d\d|20\d\d)\s*[)\]]/g, ' ')
    .replace(/\b(4k|uhd|fhd|hd|sd|2160p|1080p|720p|hdr|hdr10|dv|dolby|atmos|hevc|x265|x264|h264|h265|bluray|webrip|web-dl|dual|dublaj|altyazili|altyazılı|turkce|türkçe|tr dublaj|tr alt)\b/gi, ' ')
    .replace(/\([^)]*film[^)]*\)/gi, ' ')
    .replace(/\([^)]*dizi[^)]*\)/gi, ' ');

  s = s
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .replace(/ı/g, 'i')
    .replace(/Ğ/g, 'g')
    .replace(/ğ/g, 'g')
    .replace(/Ü/g, 'u')
    .replace(/ü/g, 'u')
    .replace(/Ş/g, 's')
    .replace(/ş/g, 's')
    .replace(/Ö/g, 'o')
    .replace(/ö/g, 'o')
    .replace(/Ç/g, 'c')
    .replace(/ç/g, 'c')
    .toLowerCase();

  if (typeof s.normalize === 'function') {
    s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  return s
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTitleVariants(raw: string): string[] {
  const variants = new Set<string>();
  const full = normalizeMediaTitle(raw);
  if (full) variants.add(full);

  // IPTV titles often combine Turkish & English like "Başlangıç / Inception" or "Başlangıç - Inception"
  for (const sep of [' / ', ' | ', ' - ']) {
    if (raw.includes(sep)) {
      for (const part of raw.split(sep)) {
        const norm = normalizeMediaTitle(part);
        if (norm.length >= 3) variants.add(norm);
      }
    }
  }
  return Array.from(variants);
}

function normalizePersonKey(name: string): string {
  return normalizeMediaTitle(name);
}

function wikimediaThumbUrl(filename?: string, width = 240): string | undefined {
  if (!filename) return undefined;
  const clean = filename.trim().replace(/\s+/g, '_');
  if (!clean) return undefined;
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(clean)}?width=${width}`;
}

async function fetchWikidataJson<T>(params: Record<string, string>, timeoutMs = 8000): Promise<T | null> {
  const qs = new URLSearchParams({ ...params, format: 'json', origin: '*' }).toString();
  const url = `https://www.wikidata.org/w/api.php?${qs}`;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      cache: 'default',
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface WbSearchResponse {
  search?: Array<{ id: string; label?: string; description?: string }>;
}

interface WbEntityClaim {
  mainsnak?: {
    datavalue?: {
      value?: string | { time?: string };
    };
  };
}

interface WbEntitiesResponse {
  entities?: Record<
    string,
    {
      id: string;
      labels?: Record<string, { value: string }>;
      descriptions?: Record<string, { value: string }>;
      aliases?: Record<string, Array<{ value: string }>>;
      claims?: Record<string, WbEntityClaim[]>;
    }
  >;
}

interface WbQuerySearchResponse {
  query?: {
    search?: Array<{ title: string }>;
  };
}

function pickBestActorHit(
  hits: Array<{ id: string; label?: string; description?: string }>
): { id: string; description?: string } | null {
  if (!hits || hits.length === 0) return null;
  const actorRegex = /(actor|actress|oyuncu|film|television|sinema|director|yönetmen|comedian|singer)/i;
  const preferred = hits.find((h) => actorRegex.test(h.description || ''));
  return preferred || hits[0];
}

function readClaimString(claims: Record<string, WbEntityClaim[]> | undefined, prop: string): string {
  const val = claims?.[prop]?.[0]?.mainsnak?.datavalue?.value;
  return typeof val === 'string' ? val : '';
}

function readClaimYear(claims: Record<string, WbEntityClaim[]> | undefined, prop: string): string {
  const val = claims?.[prop]?.[0]?.mainsnak?.datavalue?.value;
  if (val && typeof val === 'object' && typeof val.time === 'string') {
    const m = /([+-]\d{4})/.exec(val.time);
    if (m) return m[1].replace(/^[+-]/, '');
  }
  return '';
}

// Lightweight queue so DetailModal cast strip loads portraits gently without flooding TV network
let portraitActive = 0;
const portraitQueue: Array<() => void> = [];
function pumpPortraitQueue(): void {
  while (portraitActive < 3 && portraitQueue.length > 0) {
    const next = portraitQueue.shift()!;
    portraitActive++;
    next();
  }
}

export function getCachedActorPortrait(name: string): string {
  const key = normalizePersonKey(name);
  return loadActorCache()[key]?.photoUrl || '';
}

/**
 * Fetches just the actor's circular portrait photo (fast & cached) for DetailModal's Cast strip.
 */
export function fetchActorPortrait(name: string): Promise<string> {
  const key = normalizePersonKey(name);
  if (!key) return Promise.resolve('');

  const cached = loadActorCache()[key];
  if (cached && cached.photoUrl !== undefined && Date.now() - cached.fetchedAt < ACTOR_CACHE_TTL_MS) {
    return Promise.resolve(cached.photoUrl || '');
  }

  const existing = portraitInFlight.get(key);
  if (existing) return existing;

  const promise = new Promise<string>((resolve) => {
    const run = async () => {
      try {
        let searchRes = await fetchWikidataJson<WbSearchResponse>({
          action: 'wbsearchentities',
          search: name,
          language: 'tr',
          uselang: 'tr',
          limit: '5',
        });
        if (!searchRes?.search?.length) {
          searchRes = await fetchWikidataJson<WbSearchResponse>({
            action: 'wbsearchentities',
            search: name,
            language: 'en',
            uselang: 'tr',
            limit: '5',
          });
        }
        const hit = pickBestActorHit(searchRes?.search || []);
        if (!hit) {
          resolve('');
          return;
        }
        const entRes = await fetchWikidataJson<WbEntitiesResponse>({
          action: 'wbgetentities',
          ids: hit.id,
          props: 'descriptions|claims',
          languages: 'tr|en',
        });
        const ent = entRes?.entities?.[hit.id];
        const photoFile = readClaimString(ent?.claims, 'P18');
        const photoUrl = wikimediaThumbUrl(photoFile, 240) || '';
        const bio = ent?.descriptions?.tr?.value || ent?.descriptions?.en?.value || hit.description || '';

        const cache = loadActorCache();
        if (!cache[key]) {
          cache[key] = {
            name,
            qid: hit.id,
            photoUrl,
            bio,
            credits: [],
            fetchedAt: 0, // credits not fetched yet
          };
          saveActorCache();
        } else if (photoUrl && !cache[key].photoUrl) {
          cache[key].photoUrl = photoUrl;
          saveActorCache();
        }
        resolve(photoUrl);
      } catch {
        resolve('');
      } finally {
        portraitInFlight.delete(key);
        portraitActive--;
        pumpPortraitQueue();
      }
    };

    portraitQueue.push(() => {
      void run();
    });
    pumpPortraitQueue();
  });

  portraitInFlight.set(key, promise);
  return promise;
}

/**
 * Fetches full actor profile + complete Wikidata filmography (TR + EN titles, aliases, years, TMDB IDs).
 * Cached in memory & localStorage for 7 days.
 */
export async function fetchActorProfile(name: string): Promise<ActorProfile> {
  const key = normalizePersonKey(name);
  const cache = loadActorCache();
  const cached = cache[key];
  if (cached && cached.fetchedAt > 0 && Date.now() - cached.fetchedAt < ACTOR_CACHE_TTL_MS) {
    return cached;
  }

  const inflight = profileInFlight.get(key);
  if (inflight) return inflight;

  const task = (async (): Promise<ActorProfile> => {
    try {
      let qid = cached?.qid || '';
      let fallbackBio = cached?.bio || '';

      if (!qid) {
        let searchRes = await fetchWikidataJson<WbSearchResponse>({
          action: 'wbsearchentities',
          search: name,
          language: 'tr',
          uselang: 'tr',
          limit: '5',
        });
        if (!searchRes?.search?.length) {
          searchRes = await fetchWikidataJson<WbSearchResponse>({
            action: 'wbsearchentities',
            search: name,
            language: 'en',
            uselang: 'tr',
            limit: '5',
          });
        }
        const hit = pickBestActorHit(searchRes?.search || []);
        if (!hit) {
          return { name, credits: [], fetchedAt: Date.now() };
        }
        qid = hit.id;
        fallbackBio = hit.description || '';
      }

      // Parallel: actor bio/photo + CirrusSearch for ALL works where P161 (cast member) = qid
      const [actorEntRes, worksSearch1, worksSearch2] = await Promise.all([
        fetchWikidataJson<WbEntitiesResponse>({
          action: 'wbgetentities',
          ids: qid,
          props: 'descriptions|claims',
          languages: 'tr|en',
        }),
        fetchWikidataJson<WbQuerySearchResponse>({
          action: 'query',
          list: 'search',
          srsearch: `haswbstatement:P161=${qid}`,
          srlimit: '50',
        }),
        fetchWikidataJson<WbQuerySearchResponse>({
          action: 'query',
          list: 'search',
          srsearch: `haswbstatement:P161=${qid}`,
          sroffset: '50',
          srlimit: '50',
        }),
      ]);

      const actorEnt = actorEntRes?.entities?.[qid];
      const photoFile = readClaimString(actorEnt?.claims, 'P18');
      const photoUrl = wikimediaThumbUrl(photoFile, 280) || cached?.photoUrl || '';
      const bio =
        actorEnt?.descriptions?.tr?.value ||
        actorEnt?.descriptions?.en?.value ||
        fallbackBio;

      const workIds = Array.from(
        new Set([
          ...(worksSearch1?.query?.search || []).map((s) => s.title),
          ...(worksSearch2?.query?.search || []).map((s) => s.title),
        ])
      ).slice(0, 100);

      // Fetch labels, aliases, years, and TMDB IDs in up to 2 parallel batches of 50
      const batches: string[][] = [];
      for (let i = 0; i < workIds.length; i += 50) {
        batches.push(workIds.slice(i, i + 50));
      }

      const entityBatches = await Promise.all(
        batches.map((ids) =>
          fetchWikidataJson<WbEntitiesResponse>({
            action: 'wbgetentities',
            ids: ids.join('|'),
            props: 'labels|aliases|claims',
            languages: 'tr|en',
          })
        )
      );

      const credits: ActorCredit[] = [];
      for (const batch of entityBatches) {
        if (!batch?.entities) continue;
        for (const ent of Object.values(batch.entities)) {
          const labelTr = ent.labels?.tr?.value || '';
          const labelEn = ent.labels?.en?.value || '';
          if (!labelTr && !labelEn) continue;

          const aliases: string[] = [];
          for (const lang of ['tr', 'en']) {
            for (const al of ent.aliases?.[lang] || []) {
              if (al.value) aliases.push(al.value);
            }
          }

          const tmdbId =
            readClaimString(ent.claims, 'P4947') || readClaimString(ent.claims, 'P4983');
          const year = readClaimYear(ent.claims, 'P577');

          credits.push({ labelTr, labelEn, aliases, tmdbId, year });
        }
      }

      const profile: ActorProfile = {
        name,
        qid,
        photoUrl,
        bio,
        credits,
        fetchedAt: Date.now(),
      };
      cache[key] = profile;
      saveActorCache();
      return profile;
    } finally {
      profileInFlight.delete(key);
    }
  })();

  profileInFlight.set(key, task);
  return task;
}

/**
 * Matches an actor's name + optional Wikidata filmography against ALL movies & series
 * currently available in the user's IPTV catalog.
 */
export function matchActorInCatalog(
  actorName: string,
  catalog: CatalogBundle,
  profile?: ActorProfile | null
): ActorCatalogMatches {
  const actorKey = normalizePersonKey(actorName);
  const castCache = loadCastCache();

  const creditTmdbSet = new Set<string>();
  // Map normalized title -> set of valid release years (empty set = any year)
  const creditTitleYears = new Map<string, Set<string>>();

  const addCreditTitle = (raw: string, year: string) => {
    const norm = normalizeMediaTitle(raw);
    if (!norm || norm.length < 2) return;
    let ys = creditTitleYears.get(norm);
    if (!ys) {
      ys = new Set<string>();
      creditTitleYears.set(norm, ys);
    }
    if (year) ys.add(year);
  };

  if (profile?.credits) {
    for (const c of profile.credits) {
      if (c.tmdbId) creditTmdbSet.add(c.tmdbId);
      if (c.labelTr) addCreditTitle(c.labelTr, c.year);
      if (c.labelEn) addCreditTitle(c.labelEn, c.year);
      for (const al of c.aliases) addCreditTitle(al, c.year);
    }
  }

  const matchesCredit = (name: string, tmdbId?: string, itemYear?: string): boolean => {
    if (tmdbId && creditTmdbSet.has(tmdbId)) return true;
    if (creditTitleYears.size === 0) return false;

    const variants = extractTitleVariants(name);
    for (const v of variants) {
      const years = creditTitleYears.get(v);
      if (!years) continue;

      // Guard very short titles (<=4 chars like "Up", "It", "Her") with year verification when possible
      if (v.length <= 4) {
        if (itemYear && years.size > 0) {
          const yNum = Number(itemYear);
          const ok = Array.from(years).some((cy) => Math.abs(Number(cy) - yNum) <= 1);
          if (ok) return true;
        }
        continue;
      }

      // If both credit & catalog item have years, reject obvious remakes/unrelated titles (>3 yr apart)
      if (itemYear && years.size > 0) {
        const yNum = Number(itemYear);
        if (Number.isFinite(yNum) && yNum > 1900) {
          const ok = Array.from(years).some((cy) => {
            const cNum = Number(cy);
            return !Number.isFinite(cNum) || Math.abs(cNum - yNum) <= 3;
          });
          if (!ok) continue;
        }
      }

      return true;
    }
    return false;
  };

  const castContainsActor = (castStr?: string): boolean => {
    if (!castStr || !actorKey) return false;
    return normalizeMediaTitle(castStr).includes(actorKey);
  };

  const movies: VodMovie[] = [];
  const seenMovieIds = new Set<string>();
  for (const m of catalog.vodMovies) {
    const knownCast = m.cast || castCache[m.id];
    const hit =
      castContainsActor(knownCast) ||
      matchesCredit(m.name, m.tmdbId, m.year || m.releaseDate?.slice(0, 4));
    if (hit && !seenMovieIds.has(m.id)) {
      seenMovieIds.add(m.id);
      movies.push(m);
    }
  }

  const series: SeriesItem[] = [];
  const seenSeriesIds = new Set<string>();
  for (const s of catalog.seriesList) {
    const hit =
      castContainsActor(s.cast) ||
      matchesCredit(s.name, s.tmdbId, s.year || s.releaseDate?.slice(0, 4));
    if (hit && !seenSeriesIds.has(s.id)) {
      seenSeriesIds.add(s.id);
      series.push(s);
    }
  }

  // Sort newest / highest rated first
  movies.sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0) || (b.ratingNum || 0) - (a.ratingNum || 0));
  series.sort((a, b) => (Number(b.year || b.releaseDate?.slice(0, 4)) || 0) - (Number(a.year || a.releaseDate?.slice(0, 4)) || 0) || (b.ratingNum || 0) - (a.ratingNum || 0));

  return { movies, series };
}
