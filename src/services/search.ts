import type { CatalogBundle, LiveChannel, MediaKind, SeriesItem, VodMovie } from '../types/iptv';

/** Lower-cases and removes accents so that "istanbul", "İSTANBUL" and "Şişli"/"sisli" match each other. */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i');
}

// Catalogs can hold tens of thousands of entries, so fold every name only once
const foldedNames = new WeakMap<object, string>();

/** `foldedQuery` must already be passed through foldText. */
export function nameMatches(item: { name: string }, foldedQuery: string): boolean {
  let folded = foldedNames.get(item);
  if (folded === undefined) {
    folded = foldText(item.name);
    foldedNames.set(item, folded);
  }
  return folded.includes(foldedQuery);
}

export interface CatalogMatches {
  live: LiveChannel[];
  movies: VodMovie[];
  series: SeriesItem[];
}

/** Used by the search page and by the phone remote, so both show the same results. */
export function searchCatalog(
  catalog: CatalogBundle,
  query: string,
  kind: 'all' | MediaKind = 'all'
): CatalogMatches {
  const q = foldText(query.trim());
  if (q.length < 2) return { live: [], movies: [], series: [] };
  const pick = <T extends { name: string }>(own: MediaKind, items: T[], limit: number): T[] => {
    if (kind !== 'all' && kind !== own) return [];
    return items.filter((item) => nameMatches(item, q)).slice(0, kind === own ? 60 : limit);
  };
  return {
    live: pick('live', catalog.liveChannels, 18),
    movies: pick('movie', catalog.vodMovies, 24),
    series: pick('series', catalog.seriesList, 24),
  };
}
