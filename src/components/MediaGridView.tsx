import { sortInBatches } from '../services/ranking';
import { CategoryList } from './CategoryList';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Film,
  Filter,
} from 'lucide-react';
import type { Category, IptvAccount, SeriesItem, VodMovie, WatchProgress } from '../types/iptv';
import { getCachedPoster, resolvePosterFromDetail } from '../services/posterEnricher';
import { mapKeyEventToAction } from '../hooks/useRemoteControl';
import { SmartImage } from './SmartImage';
import { CatalogFilterInput } from './TvKeyboard';

interface MediaGridViewProps {
  account: IptvAccount;
  useDevProxy: boolean;
  mode: 'movies' | 'series';
  categories: Category[];
  movies?: VodMovie[];
  series?: SeriesItem[];
  progressMap?: Record<string, WatchProgress>;
  onSelectMovie?: (movie: VodMovie) => void;
  onSelectSeries?: (series: SeriesItem) => void;
}

type SortKey =
  | 'release_desc'
  | 'added_desc'
  | 'release_asc'
  | 'rating_desc'
  | 'name_asc'
  | 'name_desc'
  | 'default';

type QuickFilter = 'all' | 'recent' | 'high_rating' | 'uhd';

const PAGE_SIZE = 25;

const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: 'release_desc', label: 'Tarihe Göre (En Yeni)' },
  { value: 'added_desc', label: 'Son Eklenenler (IPTV)' },
  { value: 'release_asc', label: 'Tarihe Göre (En Eski)' },
  { value: 'rating_desc', label: 'IMDB Puanı (En Yüksek)' },
  { value: 'name_asc', label: 'İsme Göre (A → Z)' },
  { value: 'name_desc', label: 'İsme Göre (Z → A)' },
  { value: 'default', label: 'Sunucu Varsayılanı' },
];

const QUICK_FILTERS: Array<{ value: QuickFilter; label: string }> = [
  { value: 'all', label: 'Tümü' },
  { value: 'recent', label: '2024+' },
  { value: 'high_rating', label: 'IMDB 7+' },
  { value: 'uhd', label: '4K / UHD' },
];

interface SortMeta {
  year: number;
  releaseTime: number;
  rating: number;
  addedTime: number;
  isUhd: boolean;
  lowerName: string;
}

const MAX_VALID_YEAR = new Date().getFullYear() + 1;
const RE_PAREN_YEAR = /[(\[]\s*(19\d\d|20\d\d)\s*[)\]]/g;
const RE_ANY_YEAR = /\b(19\d\d|20\d\d)\b/g;
const RE_UHD = /\b(4k|uhd|2160p|hdr)\b/i;

// Cached once per item (O(N) instead of O(N log N) regex/Date parsing in comparator -> 10s becomes <25ms!)
const sortMetaCache = new WeakMap<VodMovie | SeriesItem, SortMeta>();

function extractYearFast(item: VodMovie | SeriesItem): number {
  const direct = Number(item.year || (item.releaseDate ? item.releaseDate.slice(0, 4) : 0));
  if (direct >= 1900 && direct <= MAX_VALID_YEAR) {
    return direct;
  }
  const name = item.name;
  let lastYear = 0;
  let m: RegExpExecArray | null;

  RE_PAREN_YEAR.lastIndex = 0;
  while ((m = RE_PAREN_YEAR.exec(name)) !== null) {
    const y = Number(m[1]);
    if (y >= 1900 && y <= MAX_VALID_YEAR) lastYear = y;
  }
  if (lastYear > 0) return lastYear;

  RE_ANY_YEAR.lastIndex = 0;
  while ((m = RE_ANY_YEAR.exec(name)) !== null) {
    const y = Number(m[1]);
    if (y >= 1900 && y <= MAX_VALID_YEAR) lastYear = y;
  }
  return lastYear;
}

function getSortMeta(item: VodMovie | SeriesItem): SortMeta {
  let meta = sortMetaCache.get(item);
  if (meta) return meta;

  const year = extractYearFast(item);
  let releaseTime = 0;
  const rel = item.releaseDate?.trim();
  if (rel && rel.length >= 10 && rel[4] === '-' && rel[7] === '-') {
    const parsed = Date.parse(rel.slice(0, 10));
    if (Number.isFinite(parsed)) releaseTime = parsed;
  }
  if (releaseTime === 0 && year > 0) {
    releaseTime = Date.UTC(year, 0, 1);
  }

  let rating = item.ratingNum && item.ratingNum > 0 ? item.ratingNum : 0;
  if (rating === 0 && item.rating) {
    const n = Number(item.rating);
    if (Number.isFinite(n)) rating = n;
  }

  let addedTime = item.addedTimestamp && item.addedTimestamp > 0 ? item.addedTimestamp : 0;
  if (addedTime === 0 && 'added' in item && item.added) {
    const n = Number(item.added);
    if (Number.isFinite(n) && n > 0) addedTime = n;
  }
  if (addedTime === 0 && 'lastModified' in item && item.lastModified) {
    const n = Number(item.lastModified);
    if (Number.isFinite(n) && n > 0) addedTime = n;
  }

  meta = {
    year,
    releaseTime,
    rating,
    addedTime,
    isUhd: RE_UHD.test(item.name) || (item.categoryName ? RE_UHD.test(item.categoryName) : false),
    lowerName: item.name.toLowerCase(),
  };
  sortMetaCache.set(item, meta);
  return meta;
}

function matchesQuickFilter(meta: SortMeta, filter: QuickFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'recent') return meta.year >= 2024;
  if (filter === 'high_rating') return meta.rating >= 7.0;
  if (filter === 'uhd') return meta.isUhd;
  return true;
}

function byRelease(a: SortMeta, b: SortMeta) {
  return b.year - a.year || b.releaseTime - a.releaseTime || b.addedTime - a.addedTime;
}

function sortItems<T extends VodMovie | SeriesItem>(list: T[], sortBy: SortKey): T[] {
  if (sortBy === 'default' || list.length <= 1) return list;

  // Schwartzian transform: extract cached primitives once, then compare pure numbers
  const pairs = list.map((item) => ({ item, meta: getSortMeta(item) }));

  switch (sortBy) {
    case 'release_desc':
      pairs.sort((a, b) => byRelease(a.meta, b.meta));
      break;
    case 'added_desc':
      pairs.sort(
        (a, b) =>
          b.meta.addedTime - a.meta.addedTime ||
          b.meta.releaseTime - a.meta.releaseTime
      );
      break;
    case 'release_asc':
      pairs.sort((a, b) => {
        const ya = a.meta.year || 9999;
        const yb = b.meta.year || 9999;
        if (ya !== yb) return ya - yb;
        const ra = a.meta.releaseTime || Number.MAX_SAFE_INTEGER;
        const rb = b.meta.releaseTime || Number.MAX_SAFE_INTEGER;
        return ra - rb;
      });
      break;
    case 'rating_desc':
      pairs.sort(
        (a, b) =>
          b.meta.rating - a.meta.rating ||
          b.meta.year - a.meta.year
      );
      break;
    case 'name_asc':
    case 'name_desc': {
      const byName = new Intl.Collator('tr-TR').compare;
      const direction = sortBy === 'name_asc' ? 1 : -1;
      pairs.sort((a, b) => direction * byName(a.item.name, b.item.name));
      break;
    }
  }

  return pairs.map((p) => p.item);
}

// Keep only the default ordering per source array across visits. Filtering
// the sorted list preserves stable order and avoids sorting again on edits.
const newest = new WeakMap<(SeriesItem | VodMovie)[], (SeriesItem | VodMovie)[]>();
function sortedCatalog<T extends SeriesItem | VodMovie>(items: T[], sort: SortKey): T[] {
  if (sort !== 'release_desc') return sortItems(items, sort);
  const cached = newest.get(items);
  if (cached) return cached as T[];
  const ordered = sortItems(items, sort);
  newest.set(items, ordered);
  return ordered;
}

// Prepare the first visit in short slices after the home screen has painted.
// A direct visit can fill the same cache first, in which case skip that list.
export function prepareMediaOrder(movies: VodMovie[], series: SeriesItem[]) {
  const lists = [movies, series];
  let job: Generator<void, (VodMovie | SeriesItem)[]> | undefined;
  let timer: ReturnType<typeof setTimeout>;
  function next() {
    const items = lists[0];
    if (!items) return;
    if (!newest.has(items)) {
      job ??= sortInBatches<VodMovie | SeriesItem, SortMeta>(items, getSortMeta, byRelease);
      const until = performance.now() + 4;
      for (;;) {
        const result = job.next();
        if (result.done) {
          newest.set(items, result.value);
          break;
        }
        if (performance.now() >= until) {
          timer = setTimeout(next, 8);
          return;
        }
      }
    }
    job = undefined;
    lists.shift();
    if (lists.length) timer = setTimeout(next, 8);
  }
  timer = setTimeout(next, 250);
  return () => clearTimeout(timer);
}

function filterCatalog<T extends SeriesItem | VodMovie>(items: T[], cat: string, quick: QuickFilter, query: string) {
  const q = query.trim().toLowerCase();
  if (!q && cat === 'ALL' && quick === 'all') return items;
  return items.filter(item => {
    if (cat !== 'ALL' && item.categoryId !== cat) return false;
    const meta = getSortMeta(item);
    return (!q || meta.lowerName.includes(q)) && matchesQuickFilter(meta, quick);
  });
}

const MoviePosterCard = React.memo<{
  account: IptvAccount;
  useDevProxy: boolean;
  movie: VodMovie;
  progress?: WatchProgress;
  onSelect?: (movie: VodMovie) => void;
}>(({ account, useDevProxy, movie, progress, onSelect }) => {
  const recover = useCallback(
    () => resolvePosterFromDetail(account, useDevProxy, 'movie', movie),
    [account, useDevProxy, movie]
  );
  const meta = getSortMeta(movie);
  const pct =
    progress && !progress.completed && progress.duration > 0
      ? Math.min(100, Math.max(4, (progress.position / progress.duration) * 100))
      : 0;

  return (
    <button
      type="button"
      data-focusable="true"
      className="poster-card cinematic"
      onClick={() => onSelect?.(movie)}
    >
      <div className="poster-thumb">
        <SmartImage
          src={getCachedPoster(account.id, 'movie', movie.id) || movie.streamIcon}
          secondarySrc={movie.backdrop}
          onRecoverSrc={recover}
          alt={movie.name}
          variant="poster"
        />
        <div className="poster-scrim" />
        {meta.isUhd && <span className="poster-uhd-badge">4K UHD</span>}
        {movie.rating && <span className="poster-rating">★ {movie.rating}</span>}
        {progress?.completed && (
          <span className="poster-watched-badge" title="İzlendi">
            <Check size={13} strokeWidth={3} />
          </span>
        )}
        {pct > 0 && (
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>
      <div className="poster-meta">
        <div className="poster-title">{movie.name}</div>
        <div className="poster-sub">
          {movie.year || meta.year || movie.categoryName || movie.containerExtension.toUpperCase()}
        </div>
      </div>
    </button>
  );
});

const SeriesPosterCard = React.memo<{
  account: IptvAccount;
  useDevProxy: boolean;
  item: SeriesItem;
  onSelect?: (series: SeriesItem) => void;
}>(({ account, useDevProxy, item, onSelect }) => {
  const recover = useCallback(
    () => resolvePosterFromDetail(account, useDevProxy, 'series', item),
    [account, useDevProxy, item]
  );
  const meta = getSortMeta(item);
  return (
    <button
      type="button"
      data-focusable="true"
      className="poster-card cinematic"
      onClick={() => onSelect?.(item)}
    >
      <div className="poster-thumb">
        <SmartImage
          src={getCachedPoster(account.id, 'series', item.id) || item.cover}
          secondarySrc={item.backdrop}
          onRecoverSrc={recover}
          alt={item.name}
          variant="poster"
        />
        <div className="poster-scrim" />
        {meta.isUhd && <span className="poster-uhd-badge">4K UHD</span>}
        {item.rating && <span className="poster-rating">★ {item.rating}</span>}
      </div>
      <div className="poster-meta">
        <div className="poster-title">{item.name}</div>
        <div className="poster-sub">
          {item.year || item.releaseDate?.slice(0, 4) || meta.year || item.categoryName || 'Dizi'}
        </div>
      </div>
    </button>
  );
});

const SortModal: React.FC<{
  value: SortKey;
  onSelect: (next: SortKey) => void;
  onClose: () => void;
}> = ({ value, onSelect, onClose }) => {
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      const target =
        cardRef.current?.querySelector<HTMLElement>('.track-option.active[data-focusable="true"]') ||
        cardRef.current?.querySelector<HTMLElement>('[data-focusable="true"]');
      target?.focus({ preventScroll: true });
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.keyCode === 10009 || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey, true);
      if (prev && prev.isConnected) {
        requestAnimationFrame(() => {
          if (prev.isConnected) prev.focus({ preventScroll: true });
        });
      }
    };
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      data-focus-scope="sort-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={cardRef}
        className="modal-card"
        style={{ maxWidth: 460, padding: 26, display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <h3 style={{ margin: 0, fontSize: 20, display: 'flex', alignItems: 'center', gap: 10 }}>
            <ArrowUpDown size={19} color="#ff2a3c" /> Sıralama Seç
          </h3>
          <button
            type="button"
            data-focusable="true"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
          >
            Kapat
          </button>
        </div>
        {SORT_OPTIONS.map((opt) => {
          const active = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              data-focusable="true"
              className={`track-option ${active ? 'active' : ''}`}
              onClick={() => {
                onSelect(opt.value);
                onClose();
              }}
            >
              <span>{opt.label}</span>
              {active && <Check size={18} color="#ff2a3c" />}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const MediaGridView = React.memo(({
  account,
  useDevProxy,
  mode,
  categories,
  movies = [],
  series = [],
  progressMap,
  onSelectMovie,
  onSelectSeries,
}: MediaGridViewProps) => {
  const [selectedCat, setSelectedCat] = useState<string>('ALL');
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('release_desc');
  const [sortModalOpen, setSortModalOpen] = useState(false);
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [page, setPage] = useState(1);
  const gridRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSelectedCat('ALL');
    setQuery('');
    setSortBy('release_desc');
    setQuickFilter('all');
    setPage(1);
  }, [mode]);

  useEffect(() => {
    setPage(1);
  }, [selectedCat, query, sortBy, quickFilter]);

  const sortedMovies = useMemo(() => mode === 'movies'
    ? sortedCatalog(movies, sortBy) : [], [mode, movies, sortBy]);
  const sortedSeries = useMemo(() => mode === 'series'
    ? sortedCatalog(series, sortBy) : [], [mode, series, sortBy]);
  const filteredMovies = useMemo(() =>
    filterCatalog(sortedMovies, selectedCat, quickFilter, query), [sortedMovies, selectedCat, quickFilter, query]);
  const filteredSeries = useMemo(() =>
    filterCatalog(sortedSeries, selectedCat, quickFilter, query), [sortedSeries, selectedCat, quickFilter, query]);

  const totalCount = mode === 'movies' ? filteredMovies.length : filteredSeries.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;

  const pageMovies = useMemo(
    () => (mode === 'movies' ? filteredMovies.slice(startIdx, startIdx + PAGE_SIZE) : []),
    [mode, filteredMovies, startIdx]
  );
  const pageSeries = useMemo(
    () => (mode === 'series' ? filteredSeries.slice(startIdx, startIdx + PAGE_SIZE) : []),
    [mode, filteredSeries, startIdx]
  );

  const goToPage = useCallback(
    (nextPage: number) => {
      const clamped = Math.max(1, Math.min(totalPages, nextPage));
      if (clamped === safePage) return;
      setPage(clamped);
      const main = document.querySelector<HTMLElement>('.main-content');
      if (main) main.scrollTop = 0;
      requestAnimationFrame(() => {
        const firstCard = gridRef.current?.querySelector<HTMLElement>('.poster-card[data-focusable="true"]');
        firstCard?.focus({ preventScroll: true });
      });
    },
    [totalPages, safePage]
  );

  // Instant CH+ / CH- (or PageUp / PageDown) page flipping from anywhere in Movies/Series
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[data-focus-scope]')) return;
      const action = mapKeyEventToAction(e);
      if (action === 'CHANNEL_UP') {
        e.preventDefault();
        goToPage(safePage + 1);
      } else if (action === 'CHANNEL_DOWN') {
        e.preventDefault();
        goToPage(safePage - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goToPage, safePage]);

  const currentSortLabel =
    SORT_OPTIONS.find((opt) => opt.value === sortBy)?.label || 'Tarihe Göre (En Yeni)';

  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">
          {mode === 'movies' ? (
            <Film size={30} color="#ff2a3c" />
          ) : (
            <Clapperboard size={30} color="#ff2a3c" />
          )}
          {mode === 'movies' ? 'Filmler' : 'Diziler'}
          <span style={{ fontSize: 15, color: 'var(--text-secondary)', fontWeight: 500 }}>
            ({totalCount} içerik)
          </span>
        </h1>

        <div className="toolbar-controls">
          <CatalogFilterInput
            value={query}
            placeholder={mode === 'movies' ? 'Film adı ara...' : 'Dizi adı ara...'}
            onChange={setQuery}
          />

          <button
            type="button"
            data-focusable="true"
            className="sort-box"
            style={{ cursor: 'pointer', color: '#ffffff', fontSize: 16, fontWeight: 600 }}
            onClick={() => setSortModalOpen(true)}
          >
            <ArrowUpDown size={16} color="#ff2a3c" style={{ flexShrink: 0 }} />
            <span>{currentSortLabel}</span>
          </button>
        </div>
      </div>

      {/* Quick Filter Chips + Compact Pagination */}
      <div className="filter-strip">
        <span className="filter-strip-label">
          <Filter size={14} /> Hızlı Filtre:
        </span>
        {QUICK_FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            data-focusable="true"
            className={`chip-btn ${quickFilter === f.value ? 'active' : ''}`}
            onClick={() => setQuickFilter(f.value)}
          >
            {f.label}
          </button>
        ))}

        {totalPages > 1 && (
          <div className="pagination-bar-compact">
            <button
              type="button"
              data-focusable="true"
              className="btn btn-ghost btn-sm"
              disabled={safePage <= 1}
              style={{ opacity: safePage <= 1 ? 0.4 : 1 }}
              onClick={() => goToPage(safePage - 1)}
            >
              <ChevronLeft size={16} /> Önceki
            </button>
            <span className="pagination-info">
              Sayfa {safePage} / {totalPages}
            </span>
            <button
              type="button"
              data-focusable="true"
              className="btn btn-ghost btn-sm"
              disabled={safePage >= totalPages}
              style={{ opacity: safePage >= totalPages ? 0.4 : 1 }}
              onClick={() => goToPage(safePage + 1)}
            >
              Sonraki <ChevronRight size={16} />
            </button>
          </div>
        )}
      </div>

      <div className="catalog-layout">
        <div
          className="panel-box"
          style={{ maxHeight: 'calc(100vh - 190px)', position: 'sticky', top: 20 }}
        >
          <div className="panel-header">Kategoriler</div>
          <CategoryList
            categories={categories}
            selected={selectedCat}
            onSelect={setSelectedCat}
            total={mode === 'movies' ? movies.length : series.length}
          />
        </div>

        <div>
          <div ref={gridRef} className="poster-grid">
            {mode === 'movies'
              ? pageMovies.map((m) => (
                  <MoviePosterCard
                    key={m.id}
                    account={account}
                    useDevProxy={useDevProxy}
                    movie={m}
                    progress={progressMap?.[`movie:${m.id}`]}
                    onSelect={onSelectMovie}
                  />
                ))
              : pageSeries.map((s) => (
                  <SeriesPosterCard
                    key={s.id}
                    account={account}
                    useDevProxy={useDevProxy}
                    item={s}
                    onSelect={onSelectSeries}
                  />
                ))}
          </div>

          {totalPages > 1 && (
            <div className="pagination-bar" style={{ marginTop: 26 }}>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost"
                disabled={safePage <= 1}
                style={{ opacity: safePage <= 1 ? 0.4 : 1 }}
                onClick={() => goToPage(safePage - 1)}
              >
                <ChevronLeft size={18} /> Önceki Sayfa
              </button>
              <div style={{ textAlign: 'center' }}>
                <div className="pagination-info">
                  Sayfa {safePage} / {totalPages} ({startIdx + 1}–
                  {Math.min(totalCount, startIdx + PAGE_SIZE)} / {totalCount})
                </div>
                <div className="pagination-hint">İpucu: Kumandadan CH+ / CH- ile hızlı sayfa atla</div>
              </div>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-accent"
                disabled={safePage >= totalPages}
                style={{ opacity: safePage >= totalPages ? 0.4 : 1 }}
                onClick={() => goToPage(safePage + 1)}
              >
                Sonraki Sayfa <ChevronRight size={18} />
              </button>
            </div>
          )}

          {totalCount === 0 && (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-secondary)' }}>
              Aradığın kriterde içerik bulunamadı.
            </div>
          )}
        </div>
      </div>

      {sortModalOpen && (
        <SortModal
          value={sortBy}
          onSelect={setSortBy}
          onClose={() => setSortModalOpen(false)}
        />
      )}
    </div>
  );
});
