import React, { useEffect, useMemo, useState } from 'react';
import { Clapperboard, Film, Search, Tv } from 'lucide-react';
import type { CatalogBundle, LiveChannel, SeriesItem, VodMovie } from '../types/iptv';
import { searchCatalog } from '../services/search';
import type { SearchKind } from '../remote/protocol';
import { SmartImage } from './SmartImage';

const KINDS: [SearchKind, string][] = [
  ['all', 'Tümü'],
  ['movie', 'Film'],
  ['series', 'Dizi'],
  ['live', 'Canlı TV'],
];

interface SearchViewProps {
  catalog: CatalogBundle;
  /** Search typed on the phone */
  remoteSearch?: { q: string; kind: SearchKind } | null;
  onPlayLive: (ch: LiveChannel) => void;
  onOpenMovie: (m: VodMovie) => void;
  onOpenSeries: (s: SeriesItem) => void;
}

export const SearchView: React.FC<SearchViewProps> = ({
  catalog,
  remoteSearch,
  onPlayLive,
  onOpenMovie,
  onOpenSeries,
}) => {
  const [query, setQuery] = useState(remoteSearch?.q || '');
  const [kind, setKind] = useState<SearchKind>(remoteSearch?.kind || 'all');

  useEffect(() => {
    if (!remoteSearch) return;
    setQuery(remoteSearch.q);
    setKind(remoteSearch.kind);
  }, [remoteSearch]);

  const results = useMemo(() => searchCatalog(catalog, query, kind), [catalog, query, kind]);

  const total = results.live.length + results.movies.length + results.series.length;

  return (
    <div className="page-container" style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
      <div className="page-header" style={{ marginBottom: 0 }}>
        <h1 className="page-title">
          <Search size={30} color="#ff2a3c" /> Evrensel Arama
        </h1>
      </div>

      <input
        type="text"
        data-focusable="true"
        className="search-input"
        style={{ maxWidth: 680, height: 56, fontSize: 18 }}
        placeholder="Canlı kanal, film veya dizi adı yaz..."
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        // Focusing opens the TV's own keyboard, which would cover results searched from the phone
        autoFocus={!remoteSearch}
      />

      <div className="chip-row">
        {KINDS.map(([value, text]) => (
          <button
            key={value}
            type="button"
            data-focusable="true"
            className={`chip-btn ${kind === value ? 'active' : ''}`}
            onClick={() => setKind(value)}
          >
            {text}
          </button>
        ))}
      </div>

      {query.trim().length < 2 ? (
        <div style={{ color: 'var(--text-secondary)', fontSize: 16 }}>
          Aramaya başlamak için en az 2 harf yaz (ör: beIN, TRT, Matrix, Sintel...).
        </div>
      ) : total === 0 ? (
        <div style={{ color: 'var(--text-secondary)', fontSize: 16 }}>
          &ldquo;{query}&rdquo; için sonuç bulunamadı.
        </div>
      ) : (
        <>
          {results.live.length > 0 && (
            <section>
              <h2 className="rail-title" style={{ marginBottom: 14 }}>
                <Tv size={20} color="#ff2a3c" /> Canlı TV ({results.live.length})
              </h2>
              <div className="rail-row">
                {results.live.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    data-focusable="true"
                    className="wide-card"
                    onClick={() => onPlayLive(ch)}
                  >
                    <div className="wide-thumb">
                      <SmartImage src={ch.streamIcon} title={ch.name} size="w500" contain />
                      <span className="poster-kind-badge">CANLI</span>
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{ch.name}</div>
                      <div className="poster-sub">{ch.categoryName || 'Canlı TV'}</div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {results.movies.length > 0 && (
            <section>
              <h2 className="rail-title" style={{ marginBottom: 14 }}>
                <Film size={20} color="#ff2a3c" /> Filmler ({results.movies.length})
              </h2>
              <div className="poster-grid">
                {results.movies.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    data-focusable="true"
                    className="poster-card"
                    onClick={() => onOpenMovie(m)}
                  >
                    <div className="poster-thumb">
                      <SmartImage src={m.streamIcon} title={m.name} />
                      {m.rating && <span className="poster-rating">★ {m.rating}</span>}
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{m.name}</div>
                      <div className="poster-sub">{m.year || 'Film'}</div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {results.series.length > 0 && (
            <section>
              <h2 className="rail-title" style={{ marginBottom: 14 }}>
                <Clapperboard size={20} color="#ff2a3c" /> Diziler ({results.series.length})
              </h2>
              <div className="poster-grid">
                {results.series.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    data-focusable="true"
                    className="poster-card"
                    onClick={() => onOpenSeries(s)}
                  >
                    <div className="poster-thumb">
                      <SmartImage src={s.cover} title={s.name} />
                      {s.rating && <span className="poster-rating">★ {s.rating}</span>}
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{s.name}</div>
                      <div className="poster-sub">{s.releaseDate?.slice(0, 4) || 'Dizi'}</div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};
