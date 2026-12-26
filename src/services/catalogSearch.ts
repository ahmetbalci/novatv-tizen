import type { CatalogBundle, LiveChannel, SeriesItem, VodMovie } from '../types/iptv';
import { logTv } from './tvDiagnostics';

export const SEARCH_DELAY = 300;

export interface Matches {
  live: LiveChannel[];
  movies: VodMovie[];
  series: SeriesItem[];
}

// Locale conversion per title is expensive on Tizen. Normalize small blocks
// once, and let the index go when its source list is replaced.
const BLOCK = 256;
const names = new WeakMap<{ name: string }[], string[][]>();

function* match<T extends { name: string }>(source: T[], query: string, limit: number, out: T[]) {
  if (!limit) return;
  let blocks = names.get(source);
  if (!blocks) {
    blocks = [];
    names.set(source, blocks);
  }
  for (let offset = 0; offset < source.length; offset += BLOCK) {
    const page = offset / BLOCK;
    let titles = blocks[page];
    if (!titles) {
      const raw = source.slice(offset, offset + BLOCK).map(item => item.name);
      titles = raw.join('\0').toLocaleLowerCase('tr-TR').split('\0');
      if (titles.length !== raw.length) titles = raw.map(name => name.toLocaleLowerCase('tr-TR'));
      blocks[page] = titles;
    }
    for (let i = 0; i < titles.length; i++) {
      if (titles[i].includes(query)) {
        out.push(source[offset + i]);
        if (out.length >= limit) return;
      }
    }
    yield;
  }
}

export function searchCatalog(
  catalog: CatalogBundle,
  text: string,
  done: (matches: Matches) => void,
  limits = { live: 24, movies: 36, series: 36 }
): () => void {
  const query = text.trim().toLocaleLowerCase('tr-TR');
  const result: Matches = { movies: [], series: [], live: [] };
  const started = performance.now();
  function* scan() {
    if (query.length < 2) return;
    yield* match(catalog.liveChannels, query, limits.live, result.live);
    yield* match(catalog.vodMovies, query, limits.movies, result.movies);
    yield* match(catalog.seriesList, query, limits.series, result.series);
  }
  const job = scan();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function run() {
    const until = performance.now() + 5;
    do {
      if (job.next().done) {
        logTv('search-ready', started);
        done(result);
        return;
      }
    } while (performance.now() < until);
    timer = setTimeout(run, 0);
  }
  run();
  return () => clearTimeout(timer);
}
