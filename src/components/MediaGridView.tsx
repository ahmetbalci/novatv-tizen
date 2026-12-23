import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpDown, Clapperboard, Film, Filter, Keyboard } from 'lucide-react';
import type { Category, IptvAccount, SeriesItem, VodMovie } from '../types/iptv';
import { getCachedPoster, resolvePosterFromDetail } from '../services/posterEnricher';
import { SmartImage } from './SmartImage';
import { TvKeyboardModal } from './TvKeyboard';

interface MediaGridViewProps {
  account: IptvAccount;
  useDevProxy: boolean;
  mode: 'movies' | 'series';
  categories: Category[];
  movies?: VodMovie[];
  series?: SeriesItem[];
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

const BATCH_SIZE = 64;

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

function getItemYear(item: VodMovie | SeriesItem): number {
  const maxValidYear = new Date().getFullYear() + 1;
  const direct = Number(item.year || item.releaseDate?.slice(0, 4));
  if (Number.isFinite(direct) && direct >= 1900 && direct <= maxValidYear) {
    return direct;
  }
  const parenMatches = Array.from(item.name.matchAll(/[(\[]\s*(19\d\d|20\d\d)\s*[)\]]/g));
  for (let i = parenMatches.length - 1; i >= 0; i--) {
    const y = Number(parenMatches[i][1]);
    if (y >= 1900 && y <= maxValidYear) return y;
  }
  const anyMatches = Array.from(item.name.matchAll(/\b(19\d\d|20\d\d)\b/g));
  for (let i = anyMatches.length - 1; i >= 0; i--) {
    const y = Number(anyMatches[i][1]);
    if (y >= 1900 && y <= maxValidYear) return y;
  }
  return 0;
}

/**
 * Computes a sortable release timestamp (ms) using full YYYY-MM-DD when available,
 * otherwise falling back cleanly to the release year (YYYY-01-01) so 2026 ALWAYS
 * ranks above 2025, 2024, 2022, etc.
 */
function getItemReleaseTime(item: VodMovie | SeriesItem): number {
  const rel = item.releaseDate?.trim();
  if (rel && /^\d{4}-\d{2}-\d{2}/.test(rel)) {
    const parsed = Date.parse(rel.slice(0, 10));
    if (Number.isFinite(parsed)) return parsed;
  }
  const year = getItemYear(item);
  if (year > 0) {
    return Date.UTC(year, 0, 1);
  }
  return 0;
}

function getItemRating(item: VodMovie | SeriesItem): number {
  if (item.ratingNum && item.ratingNum > 0) return item.ratingNum;
  const n = Number(item.rating);
  return Number.isFinite(n) ? n : 0;
}

function getItemAddedTime(item: VodMovie | SeriesItem): number {
  if (item.addedTimestamp && item.addedTimestamp > 0) return item.addedTimestamp;
  if ('added' in item && item.added) {
    const n = Number(item.added);
    if (Number.isFinite(n) && n > 0) return n;
  }
  if ('lastModified' in item && item.lastModified) {
    const n = Number(item.lastModified);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function matchesQuickFilter(item: VodMovie | SeriesItem, filter: QuickFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'recent') return getItemYear(item) >= 2024;
  if (filter === 'high_rating') return getItemRating(item) >= 7.0;
  if (filter === 'uhd') {
    const hay = `${item.name} ${item.categoryName || ''}`;
    return /\b(4k|uhd|2160p|hdr)\b/i.test(hay);
  }
  return true;
}

function sortItems<T extends VodMovie | SeriesItem>(list: T[], sortBy: SortKey): T[] {
  if (sortBy === 'default') return list;
  const copy = [...list];
  copy.sort((a, b) => {
    switch (sortBy) {
      case 'release_desc': {
        // Strictly newest release year/date first; tie-break by newest IPTV added timestamp
        const yearDiff = getItemYear(b) - getItemYear(a);
        if (yearDiff !== 0) return yearDiff;
        const relDiff = getItemReleaseTime(b) - getItemReleaseTime(a);
        if (relDiff !== 0) return relDiff;
        return getItemAddedTime(b) - getItemAddedTime(a);
      }
      case 'added_desc': {
        const addedDiff = getItemAddedTime(b) - getItemAddedTime(a);
        if (addedDiff !== 0) return addedDiff;
        return getItemReleaseTime(b) - getItemReleaseTime(a);
      }
      case 'release_asc': {
        const ya = getItemYear(a) || 9999;
        const yb = getItemYear(b) || 9999;
        if (ya !== yb) return ya - yb;
        const ra = getItemReleaseTime(a) || Number.MAX_SAFE_INTEGER;
        const rb = getItemReleaseTime(b) || Number.MAX_SAFE_INTEGER;
        return ra - rb;
      }
      case 'rating_desc': {
        const rDiff = getItemRating(b) - getItemRating(a);
        return rDiff !== 0 ? rDiff : getItemYear(b) - getItemYear(a);
      }
      case 'name_asc':
        return a.name.localeCompare(b.name, 'tr-TR');
      case 'name_desc':
        return b.name.localeCompare(a.name, 'tr-TR');
      default:
        return 0;
    }
  });
  return copy;
}

export const MediaGridView: React.FC<MediaGridViewProps> = ({
  account,
  useDevProxy,
  mode,
  categories,
  movies = [],
  series = [],
  onSelectMovie,
  onSelectSeries,
}) => {
  const [selectedCat, setSelectedCat] = useState<string>('ALL');
  const [query, setQuery] = useState('');
  const [kbOpen, setKbOpen] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>('release_desc');
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [renderLimit, setRenderLimit] = useState(BATCH_SIZE);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSelectedCat('ALL');
    setQuery('');
    setSortBy('release_desc');
    setQuickFilter('all');
    setRenderLimit(BATCH_SIZE);
  }, [mode]);

  useEffect(() => {
    setRenderLimit(BATCH_SIZE);
  }, [selectedCat, query, sortBy, quickFilter]);

  const filteredMovies = useMemo(() => {
    if (mode !== 'movies') return [];
    const q = query.trim().toLowerCase();
    const base = movies.filter((m) => {
      if (selectedCat !== 'ALL' && m.categoryId !== selectedCat) return false;
      if (q && !m.name.toLowerCase().includes(q)) return false;
      if (!matchesQuickFilter(m, quickFilter)) return false;
      return true;
    });
    return sortItems(base, sortBy);
  }, [mode, movies, selectedCat, query, quickFilter, sortBy]);

  const filteredSeries = useMemo(() => {
    if (mode !== 'series') return [];
    const q = query.trim().toLowerCase();
    const base = series.filter((s) => {
      if (selectedCat !== 'ALL' && s.categoryId !== selectedCat) return false;
      if (q && !s.name.toLowerCase().includes(q)) return false;
      if (!matchesQuickFilter(s, quickFilter)) return false;
      return true;
    });
    return sortItems(base, sortBy);
  }, [mode, series, selectedCat, query, quickFilter, sortBy]);

  const totalCount = mode === 'movies' ? filteredMovies.length : filteredSeries.length;

  // Seamless auto-loading as user scrolls (NO "Daha Fazla Yükle" button ever!)
  // Includes scroll fallback for legacy Tizen 3.0 (Chromium 47) without IntersectionObserver
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || renderLimit >= totalCount) return;

    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setRenderLimit((prev) => Math.min(totalCount, prev + BATCH_SIZE));
          }
        },
        { rootMargin: '1400px 0px' }
      );
      observer.observe(sentinel);
      return () => observer.disconnect();
    }

    const scrollHost = sentinel.closest('.main-content') || window;
    const onScroll = () => {
      const rect = sentinel.getBoundingClientRect();
      if (rect.top < window.innerHeight + 1200) {
        setRenderLimit((prev) => Math.min(totalCount, prev + BATCH_SIZE));
      }
    };
    scrollHost.addEventListener('scroll', onScroll, { passive: true });
    return () => scrollHost.removeEventListener('scroll', onScroll);
  }, [renderLimit, totalCount]);

  const handleCardFocus = (index: number) => {
    if (index >= renderLimit - 36 && renderLimit < totalCount) {
      setRenderLimit((prev) => Math.min(totalCount, prev + BATCH_SIZE));
    }
  };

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
          <input
            type="text"
            data-focusable="true"
            className="search-input"
            placeholder={mode === 'movies' ? 'Film adı ara...' : 'Dizi adı ara...'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="button"
            data-focusable="true"
            className="btn btn-ghost"
            onClick={() => setKbOpen(true)}
            title="TV Ekran Klavyesi"
          >
            <Keyboard size={18} /> Klavye
          </button>

          <div className="sort-box">
            <ArrowUpDown size={16} color="#ff2a3c" style={{ flexShrink: 0 }} />
            <select
              data-focusable="true"
              className="sort-select"
              aria-label="Sırala"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Quick Filter Chips Bar */}
      {kbOpen && (
        <TvKeyboardModal
          title={mode === 'movies' ? 'Film Ara' : 'Dizi Ara'}
          value={query}
          placeholder={mode === 'movies' ? 'Film adı...' : 'Dizi adı...'}
          onChange={setQuery}
          onClose={() => setKbOpen(false)}
        />
      )}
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
      </div>

      <div className="catalog-layout">
        <div
          className="panel-box"
          style={{ maxHeight: 'calc(100vh - 190px)', position: 'sticky', top: 20 }}
        >
          <div className="panel-header">Kategoriler</div>
          <div className="panel-scroll">
            <button
              type="button"
              data-focusable="true"
              className={`cat-item ${selectedCat === 'ALL' ? 'active' : ''}`}
              onClick={() => setSelectedCat('ALL')}
            >
              <span>Tümü</span>
              <span>{mode === 'movies' ? movies.length : series.length}</span>
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                data-focusable="true"
                className={`cat-item ${selectedCat === cat.id ? 'active' : ''}`}
                onClick={() => setSelectedCat(cat.id)}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {cat.name}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="poster-grid">
            {mode === 'movies'
              ? filteredMovies.slice(0, renderLimit).map((m, idx) => (
                  <button
                    key={m.id}
                    type="button"
                    data-focusable="true"
                    className="poster-card"
                    onFocus={() => handleCardFocus(idx)}
                    onClick={() => onSelectMovie?.(m)}
                  >
                    <div className="poster-thumb">
                      <SmartImage
                        src={getCachedPoster(account.id, 'movie', m.id) || m.streamIcon}
                        secondarySrc={m.backdrop}
                        onRecoverSrc={() =>
                          resolvePosterFromDetail(account, useDevProxy, 'movie', m)
                        }
                        alt={m.name}
                        variant="poster"
                      />
                      {m.rating && <span className="poster-rating">★ {m.rating}</span>}
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{m.name}</div>
                      <div className="poster-sub">
                        {m.year || m.categoryName || m.containerExtension.toUpperCase()}
                      </div>
                    </div>
                  </button>
                ))
              : filteredSeries.slice(0, renderLimit).map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    data-focusable="true"
                    className="poster-card"
                    onFocus={() => handleCardFocus(idx)}
                    onClick={() => onSelectSeries?.(s)}
                  >
                    <div className="poster-thumb">
                      <SmartImage
                        src={getCachedPoster(account.id, 'series', s.id) || s.cover}
                        secondarySrc={s.backdrop}
                        onRecoverSrc={() =>
                          resolvePosterFromDetail(account, useDevProxy, 'series', s)
                        }
                        alt={s.name}
                        variant="poster"
                      />
                      {s.rating && <span className="poster-rating">★ {s.rating}</span>}
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{s.name}</div>
                      <div className="poster-sub">
                        {s.year || s.releaseDate?.slice(0, 4) || s.categoryName || 'Dizi'}
                      </div>
                    </div>
                  </button>
                ))}
          </div>

          {/* Invisible auto-load sentinel — loads next batch seamlessly before you reach bottom */}
          {renderLimit < totalCount && <div ref={sentinelRef} style={{ height: 40 }} />}

          {totalCount === 0 && (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-secondary)' }}>
              Aradığın kriterde içerik bulunamadı.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
