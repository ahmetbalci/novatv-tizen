import React, { useEffect, useMemo, useState } from 'react';
import { Clapperboard, Film } from 'lucide-react';
import type { Category, SeriesItem, VodMovie } from '../types/iptv';
import { foldText, nameMatches } from '../services/search';

interface MediaGridViewProps {
  mode: 'movies' | 'series';
  categories: Category[];
  movies?: VodMovie[];
  series?: SeriesItem[];
  onSelectMovie?: (movie: VodMovie) => void;
  onSelectSeries?: (series: SeriesItem) => void;
}

const PAGE_SIZE = 48;

export const MediaGridView: React.FC<MediaGridViewProps> = ({
  mode,
  categories,
  movies = [],
  series = [],
  onSelectMovie,
  onSelectSeries,
}) => {
  const [selectedCat, setSelectedCat] = useState<string>('ALL');
  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    setSelectedCat('ALL');
    setQuery('');
    setVisibleCount(PAGE_SIZE);
  }, [mode]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [selectedCat, query]);

  const filteredMovies = useMemo(() => {
    if (mode !== 'movies') return [];
    const q = foldText(query.trim());
    return movies.filter((m) => {
      if (selectedCat !== 'ALL' && m.categoryId !== selectedCat) return false;
      if (q && !nameMatches(m, q)) return false;
      return true;
    });
  }, [mode, movies, selectedCat, query]);

  const filteredSeries = useMemo(() => {
    if (mode !== 'series') return [];
    const q = foldText(query.trim());
    return series.filter((s) => {
      if (selectedCat !== 'ALL' && s.categoryId !== selectedCat) return false;
      if (q && !nameMatches(s, q)) return false;
      return true;
    });
  }, [mode, series, selectedCat, query]);

  const totalCount = mode === 'movies' ? filteredMovies.length : filteredSeries.length;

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
        <input
          type="text"
          data-focusable="true"
          className="search-input"
          placeholder={mode === 'movies' ? 'Film adı ara...' : 'Dizi adı ara...'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="catalog-layout">
        <div className="panel-box" style={{ maxHeight: 'calc(100vh - 150px)', position: 'sticky', top: 20 }}>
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
              ? filteredMovies.slice(0, visibleCount).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    data-focusable="true"
                    className="poster-card"
                    onClick={() => onSelectMovie?.(m)}
                  >
                    <div className="poster-thumb">
                      {m.streamIcon ? (
                        <img src={m.streamIcon} alt={m.name} loading="lazy" />
                      ) : (
                        <div className="poster-fallback">{m.name}</div>
                      )}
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
              : filteredSeries.slice(0, visibleCount).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    data-focusable="true"
                    className="poster-card"
                    onClick={() => onSelectSeries?.(s)}
                  >
                    <div className="poster-thumb">
                      {s.cover ? (
                        <img src={s.cover} alt={s.name} loading="lazy" />
                      ) : (
                        <div className="poster-fallback">{s.name}</div>
                      )}
                      {s.rating && <span className="poster-rating">★ {s.rating}</span>}
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{s.name}</div>
                      <div className="poster-sub">
                        {s.releaseDate?.slice(0, 4) || s.categoryName || 'Dizi'}
                      </div>
                    </div>
                  </button>
                ))}
          </div>

          {visibleCount < totalCount && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 28 }}>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-accent"
                onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
              >
                Daha Fazla Yükle ({totalCount - visibleCount} içerik kaldı)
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
    </div>
  );
};
