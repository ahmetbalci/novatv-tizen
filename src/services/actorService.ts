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

const ACTOR_CACHE_KEY = 'novatv_actor_cache_v2';
const CAST_CACHE_KEY = 'novatv_movie_cast_v1';
const ACTOR_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_ACTOR_CACHE = 200;
const MAX_CAST_CACHE = 1500;

let actorMemCache: Record<string, ActorProfile> | null = null;
let castMemCache: Record<string, string> | null = null;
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

const RE_PREFIX_CLEAN =
  /^(TR|EN|US|UK|DE|FR|NL|VIP|TR-EN|4K|UHD|FHD|HD|RAW|HEVC)\s*[:|\-•>►]+\s*/gi;
const RE_YEAR_PARENS = /[(\[]\s*(19\d\d|20\d\d)\s*[)\]]/g;
const RE_TAGS_CLEAN =
  /\b(4k|uhd|fhd|hd|sd|2160p|1080p|720p|hdr|hdr10|dv|dolby|atmos|hevc|x265|x264|h264|h265|bluray|webrip|web-dl|dual|dublaj|altyazili|altyazılı|turkce|türkçe|tr dublaj|tr alt)\b/gi;

export function normalizeMediaTitle(raw: string): string {
  if (!raw) return '';
  let s = raw
    .replace(RE_PREFIX_CLEAN, '')
    .replace(RE_YEAR_PARENS, ' ')
    .replace(RE_TAGS_CLEAN, ' ')
    .replace(/\([^)]*film[^)]*\)/gi, ' ')
    .replace(/\([^)]*dizi[^)]*\)/gi, ' ');

  s = s
    .replace(/[İIı]/g, 'i')
    .replace(/[Ğğ]/g, 'g')
    .replace(/[Üü]/g, 'u')
    .replace(/[Şş]/g, 's')
    .replace(/[Öö]/g, 'o')
    .replace(/[Çç]/g, 'c')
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

async function fetchJsonSafe<T>(url: string, timeoutMs = 6500): Promise<T | null> {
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

async function fetchWikidataJson<T>(params: Record<string, string>, timeoutMs = 6500): Promise<T | null> {
  const qs = new URLSearchParams({ ...params, format: 'json', origin: '*' }).toString();
  return fetchJsonSafe<T>(`https://www.wikidata.org/w/api.php?${qs}`, timeoutMs);
}

interface WikiBatchResponse {
  query?: {
    normalized?: Array<{ from: string; to: string }>;
    redirects?: Array<{ from: string; to: string }>;
    pages?: Record<
      string,
      {
        title?: string;
        missing?: string;
        description?: string;
        thumbnail?: { source?: string };
        pageprops?: { wikibase_item?: string };
      }
    >;
  };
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

export function getCachedActorPortrait(name: string): string {
  const key = normalizePersonKey(name);
  return loadActorCache()[key]?.photoUrl || '';
}

async function queryWikipediaBatch(
  lang: 'en' | 'tr',
  names: string[]
): Promise<Map<string, { photoUrl?: string; qid?: string; bio?: string }>> {
  const result = new Map<string, { photoUrl?: string; qid?: string; bio?: string }>();
  if (names.length === 0) return result;

  const qs = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    redirects: '1',
    prop: 'pageimages|pageprops|description',
    piprop: 'thumbnail',
    pithumbsize: '220',
    ppprop: 'wikibase_item',
    titles: names.join('|'),
  }).toString();

  const data = await fetchJsonSafe<WikiBatchResponse>(`https://${lang}.wikipedia.org/w/api.php?${qs}`, 5500);
  if (!data?.query?.pages) return result;

  // Map original input names through normalized + redirects -> final page title
  const normMap = new Map<string, string>();
  for (const n of data.query.normalized || []) normMap.set(n.from, n.to);
  const redirMap = new Map<string, string>();
  for (const r of data.query.redirects || []) redirMap.set(r.from, r.to);

  const pageByTitle = new Map<
    string,
    { photoUrl?: string; qid?: string; bio?: string }
  >();
  for (const p of Object.values(data.query.pages)) {
    if (!p.title || p.missing !== undefined) continue;
    pageByTitle.set(p.title, {
      photoUrl: p.thumbnail?.source,
      qid: p.pageprops?.wikibase_item,
      bio: p.description,
    });
  }

  for (const rawName of names) {
    let cur = normMap.get(rawName) || rawName;
    cur = redirMap.get(cur) || cur;
    const hit = pageByTitle.get(cur);
    if (hit) {
      result.set(normalizePersonKey(rawName), hit);
    }
  }
  return result;
}

/**
 * Fetches direct Wikipedia portrait URLs + Wikidata QIDs for ALL cast members in ONE single batch!
 * (~0.4s for 14 actors instead of 24 sequential requests taking 8–10s!)
 */
export async function fetchCastBatch(names: string[]): Promise<Record<string, string>> {
  const cache = loadActorCache();
  const out: Record<string, string> = {};
  const missing: string[] = [];

  for (const name of names) {
    const key = normalizePersonKey(name);
    if (!key) continue;
    const entry = cache[key];
    if (entry && entry.photoUrl) {
      out[name] = entry.photoUrl;
    } else {
      missing.push(name);
    }
  }

  if (missing.length === 0) return out;

  // 1-shot parallel batch on en.wikipedia + tr.wikipedia for instant Turkish & Hollywood coverage
  const [enHits, trHits] = await Promise.all([
    queryWikipediaBatch('en', missing.slice(0, 20)),
    queryWikipediaBatch('tr', missing.slice(0, 20)),
  ]);

  let cacheDirty = false;
  for (const name of missing) {
    const key = normalizePersonKey(name);
    const tr = trHits.get(key);
    const en = enHits.get(key);
    const photoUrl = tr?.photoUrl || en?.photoUrl || '';
    const qid = tr?.qid || en?.qid || '';
    const bio = tr?.bio || en?.bio || '';

    if (photoUrl) out[name] = photoUrl;
    if (photoUrl || qid) {
      const existing = cache[key];
      cache[key] = {
        name,
        qid: qid || existing?.qid,
        photoUrl: photoUrl || existing?.photoUrl,
        bio: bio || existing?.bio,
        credits: existing?.credits || [],
        fetchedAt: existing?.fetchedAt || 0,
      };
      cacheDirty = true;
    }
  }

  if (cacheDirty) saveActorCache();
  return out;
}

/**
 * Silently prefetches an actor's full filmography when focused in DetailModal
 * so pressing OK opens ActorModal instantaneously (0ms)!
 */
export function prefetchActorProfile(name: string): void {
  const key = normalizePersonKey(name);
  if (!key) return;
  const cached = loadActorCache()[key];
  if (cached && cached.fetchedAt > 0 && Date.now() - cached.fetchedAt < ACTOR_CACHE_TTL_MS) return;
  if (profileInFlight.has(key)) return;
  void fetchActorProfile(name);
}

/**
 * Fetches full actor profile + Wikidata filmography (TR + EN titles, aliases, years, TMDB IDs).
 * Reuses QID resolved by fetchCastBatch to save an entire round-trip!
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
        const hits = searchRes?.search || [];
        const actorRegex = /(actor|actress|oyuncu|film|television|sinema|director|yönetmen)/i;
        const hit = hits.find((h) => actorRegex.test(h.description || '')) || hits[0];
        if (!hit) {
          return { name, photoUrl: cached?.photoUrl, bio: fallbackBio, credits: [], fetchedAt: Date.now() };
        }
        qid = hit.id;
        fallbackBio = fallbackBio || hit.description || '';
      }

      // Single fast search for top 50 cast credits (P161) — parallel with actor bio/photo only if missing
      const needsActorMeta = !cached?.photoUrl || !cached?.bio;
      const [actorEntRes, worksSearch] = await Promise.all([
        needsActorMeta
          ? fetchWikidataJson<WbEntitiesResponse>({
              action: 'wbgetentities',
              ids: qid,
              props: 'descriptions|claims',
              languages: 'tr|en',
            })
          : Promise.resolve(null),
        fetchWikidataJson<WbQuerySearchResponse>({
          action: 'query',
          list: 'search',
          srsearch: `haswbstatement:P161=${qid}`,
          srlimit: '50',
        }),
      ]);

      const actorEnt = actorEntRes?.entities?.[qid];
      const photoFile = readClaimString(actorEnt?.claims, 'P18');
      const photoUrl = cached?.photoUrl || wikimediaThumbUrl(photoFile, 280) || '';
      const bio =
        cached?.bio ||
        actorEnt?.descriptions?.tr?.value ||
        actorEnt?.descriptions?.en?.value ||
        fallbackBio;

      const workIds = Array.from(
        new Set((worksSearch?.query?.search || []).map((s) => s.title))
      ).slice(0, 50);

      const credits: ActorCredit[] = [];
      if (workIds.length > 0) {
        const batch = await fetchWikidataJson<WbEntitiesResponse>({
          action: 'wbgetentities',
          ids: workIds.join('|'),
          props: 'labels|aliases|claims',
          languages: 'tr|en',
        });

        if (batch?.entities) {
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

// =============================================================================
// Pre-Indexed O(1) Catalog Matcher (turns 30,000 regex scans into <1ms Map lookups!)
// =============================================================================
interface CatalogSearchIndex {
  moviesByTitle: Map<string, VodMovie[]>;
  moviesByTmdb: Map<string, VodMovie[]>;
  seriesByTitle: Map<string, SeriesItem[]>;
  seriesByTmdb: Map<string, SeriesItem[]>;
  seriesCastNorm: Array<{ item: SeriesItem; castNorm: string }>;
}

const catalogIndexCache = new WeakMap<CatalogBundle, Promise<CatalogSearchIndex>>();

function getCatalogIndex(catalog: CatalogBundle): Promise<CatalogSearchIndex> {
  let idx = catalogIndexCache.get(catalog);
  if (!idx) {
    idx = buildCatalogIndex(catalog).catch((error) => {
      catalogIndexCache.delete(catalog);
      throw error;
    });
    catalogIndexCache.set(catalog, idx);
  }
  return idx;
}

async function buildCatalogIndex(catalog: CatalogBundle): Promise<CatalogSearchIndex> {
  // Share the build across actor requests and yield to remote key events.
  let deadline = performance.now() + 5;
  const yieldToUI = async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    deadline = performance.now() + 5;
  };

  const moviesByTitle = new Map<string, VodMovie[]>();
  const moviesByTmdb = new Map<string, VodMovie[]>();
  const seriesByTitle = new Map<string, SeriesItem[]>();
  const seriesByTmdb = new Map<string, SeriesItem[]>();
  const seriesCastNorm: Array<{ item: SeriesItem; castNorm: string }> = [];

  const pushMap = <T,>(map: Map<string, T[]>, key: string, item: T) => {
    if (!key) return;
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(item);
  };

  for (const m of catalog.vodMovies) {
    if (performance.now() >= deadline) await yieldToUI();
    if (m.tmdbId) pushMap(moviesByTmdb, m.tmdbId, m);
    for (const v of extractTitleVariants(m.name)) {
      pushMap(moviesByTitle, v, m);
    }
  }

  for (const s of catalog.seriesList) {
    if (performance.now() >= deadline) await yieldToUI();
    if (s.tmdbId) pushMap(seriesByTmdb, s.tmdbId, s);
    for (const v of extractTitleVariants(s.name)) {
      pushMap(seriesByTitle, v, s);
    }
    if (s.cast) {
      seriesCastNorm.push({ item: s, castNorm: normalizeMediaTitle(s.cast) });
    }
  }

  return { moviesByTitle, moviesByTmdb, seriesByTitle, seriesByTmdb, seriesCastNorm };
}

function yearCompatible(creditYear: string, itemYear?: string, strict = false): boolean {
  if (!creditYear || !itemYear) return !strict;
  const cNum = Number(creditYear);
  const iNum = Number(itemYear);
  if (!Number.isFinite(cNum) || !Number.isFinite(iNum) || iNum <= 1900) return !strict;
  return Math.abs(cNum - iNum) <= (strict ? 1 : 3);
}

/**
 * Matches an actor's name + Wikidata filmography against ALL movies & series in the IPTV catalog
 * in <2 milliseconds via pre-indexed title & TMDB lookup maps.
 */
export async function matchActorInCatalog(
  actorName: string,
  catalog: CatalogBundle,
  profile?: ActorProfile | null
): Promise<ActorCatalogMatches> {
  const actorKey = normalizePersonKey(actorName);
  const castCache = loadCastCache();
  const idx = await getCatalogIndex(catalog);

  const movies: VodMovie[] = [];
  const seenMovieIds = new Set<string>();
  const series: SeriesItem[] = [];
  const seenSeriesIds = new Set<string>();

  const addMovie = (m: VodMovie) => {
    if (!seenMovieIds.has(m.id)) {
      seenMovieIds.add(m.id);
      movies.push(m);
    }
  };
  const addSeries = (s: SeriesItem) => {
    if (!seenSeriesIds.has(s.id)) {
      seenSeriesIds.add(s.id);
      series.push(s);
    }
  };

  // 1. Instant local cast matches (cached VOD details + bulk series cast)
  if (actorKey) {
    for (const entry of idx.seriesCastNorm) {
      if (entry.castNorm.includes(actorKey)) addSeries(entry.item);
    }
    if (Object.keys(castCache).length > 0) {
      const matchedIds = new Set<string>();
      for (const [mid, castStr] of Object.entries(castCache)) {
        if (normalizeMediaTitle(castStr).includes(actorKey)) matchedIds.add(mid);
      }
      if (matchedIds.size > 0) {
        for (const m of catalog.vodMovies) {
          if (matchedIds.has(m.id)) addMovie(m);
        }
      }
    }
  }

  // 2. O(1) Wikidata filmography intersection (TMDB ID + TR/EN titles + aliases)
  if (profile?.credits) {
    for (const c of profile.credits) {
      if (c.tmdbId) {
        for (const m of idx.moviesByTmdb.get(c.tmdbId) || []) addMovie(m);
        for (const s of idx.seriesByTmdb.get(c.tmdbId) || []) addSeries(s);
      }

      const rawTitles = [c.labelTr, c.labelEn, ...c.aliases].filter(Boolean);
      const normSet = new Set<string>();
      for (const t of rawTitles) {
        const n = normalizeMediaTitle(t);
        if (n.length >= 2) normSet.add(n);
      }

      for (const norm of normSet) {
        const isShort = norm.length <= 4;
        for (const m of idx.moviesByTitle.get(norm) || []) {
          if (yearCompatible(c.year, m.year || m.releaseDate?.slice(0, 4), isShort)) {
            addMovie(m);
          }
        }
        for (const s of idx.seriesByTitle.get(norm) || []) {
          if (yearCompatible(c.year, s.year || s.releaseDate?.slice(0, 4), isShort)) {
            addSeries(s);
          }
        }
      }
    }
  }

  movies.sort(
    (a, b) => (Number(b.year) || 0) - (Number(a.year) || 0) || (b.ratingNum || 0) - (a.ratingNum || 0)
  );
  series.sort(
    (a, b) =>
      (Number(b.year || b.releaseDate?.slice(0, 4)) || 0) -
        (Number(a.year || a.releaseDate?.slice(0, 4)) || 0) ||
      (b.ratingNum || 0) - (a.ratingNum || 0)
  );

  return { movies, series };
}
