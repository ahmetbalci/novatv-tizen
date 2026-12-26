import { searchCatalog, SEARCH_DELAY, type Matches } from '../services/catalogSearch';
import React, { useEffect, useState } from 'react';
import { Clapperboard, Film, Search, Tv } from 'lucide-react';
import type { CatalogBundle, LiveChannel, SeriesItem, VodMovie } from '../types/iptv';
import { isTizenRuntime } from '../services/urlParser';
import { ChannelBadgeFallback, SmartImage } from './SmartImage';
import { TvKeyboard } from './TvKeyboard';

interface SearchViewProps {
  catalog: CatalogBundle;
  initialQuery?: string;
  onPlayLive: (ch: LiveChannel) => void;
  onOpenMovie: (m: VodMovie) => void;
  onOpenSeries: (s: SeriesItem) => void;
}

const EMPTY: Matches = { live: [], movies: [], series: [] };

export const SearchView: React.FC<SearchViewProps> = ({
  catalog,
  initialQuery = '',
  onPlayLive,
  onOpenMovie,
  onOpenSeries,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const tizen = isTizenRuntime();

  useEffect(() => {
    if (initialQuery) setQuery(initialQuery);
  }, [initialQuery]);

  const text = query.trim();
  const [completed, setCompleted] = useState({ text: '', results: EMPTY, catalog });
  const pending = text.length >= 2 && (completed.text !== text || completed.catalog !== catalog);

  useEffect(() => {
    if (text.length < 2) {
      if (completed.text) setCompleted({ text: '', results: EMPTY, catalog });
      return;
    }
    if (!pending) return;
    let cancel: (() => void) | undefined;
    const timer = setTimeout(() => {
      cancel = searchCatalog(catalog, text, results => setCompleted({ text, results, catalog }));
    }, SEARCH_DELAY);
    return () => {
      clearTimeout(timer);
      cancel?.();
    };
  }, [catalog, text, pending, completed.text]);

  return (
    <div className="page-container" style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <div className="page-header" style={{ marginBottom: 0 }}>
        <h1 className="page-title">
          <Search size={30} color="#ff2a3c" /> Evrensel Arama
        </h1>
      </div>

      {/* Netflix TV Style: Left Turkish On-Screen Keyboard + Right Live Results */}
      <div className="search-tv-layout">
        <div className="search-kb-col">
          {tizen ? (
            <div
              className="search-input"
              style={{
                width: '100%',
                height: 52,
                fontSize: 18,
                display: 'flex',
                alignItems: 'center',
                color: query ? '#ffffff' : 'var(--text-muted)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {query || 'Kanal, film veya dizi ara...'}
            </div>
          ) : (
            <input
              type="text"
              data-focusable="true"
              className="search-input"
              style={{ width: '100%', height: 52, fontSize: 18 }}
              placeholder="Kanal, film veya dizi ara..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          <TvKeyboard value={query} onChange={setQuery} compact />
          <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            TV kumandasıyla sol klavyeyi kullanabilir, PC klavyesinden yazabilir veya Telefon
            Kumandası ile arayabilirsin.
          </div>
        </div>

        <div className="search-results-col" aria-busy={pending}
          onClickCapture={pending ? event => event.stopPropagation() : undefined}>
          {pending && (!completed.text || completed.catalog !== catalog) ? (
            <div className="card-box">Aranıyor…</div>
          ) : (
            <SearchResults
              query={text.length < 2 ? '' : completed.text}
              results={completed.results}
              onPlayLive={onPlayLive}
              onOpenMovie={onOpenMovie}
              onOpenSeries={onOpenSeries}
            />
          )}
        </div>
      </div>
    </div>
  );
};

// Editing text should update just the keyboard, not rebuild every poster.
const SearchResults = React.memo(({
  results, query, onPlayLive, onOpenMovie, onOpenSeries,
}: Omit<SearchViewProps, 'catalog' | 'initialQuery'> & { results: Matches; query: string }) => {
  const total = results.live.length + results.movies.length + results.series.length;
  return (
    <>
      {query.trim().length < 2 ? (
        <div className="card-box" style={{ color: 'var(--text-secondary)', fontSize: 16 }}>
          Aramaya başlamak için en az 2 harf yaz (ör: TRT, beIN, Uzak Şehir, Matrix...).
        </div>
      ) : total === 0 ? (
        <div className="card-box" style={{ color: 'var(--text-secondary)', fontSize: 16 }}>
          &ldquo;{query}&rdquo; için sonuç bulunamadı.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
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
                      <SmartImage
                        src={ch.streamIcon}
                        alt={ch.name}
                        variant="logo"
                        fallback={
                          <ChannelBadgeFallback
                            name={ch.name}
                            style={{ width: '100%', height: '100%', fontSize: 20, borderRadius: 0 }}
                          />
                        }
                      />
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
                      <SmartImage src={m.streamIcon} secondarySrc={m.backdrop} alt={m.name} variant="poster" />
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
                      <SmartImage src={s.cover} secondarySrc={s.backdrop} alt={s.name} variant="poster" />
                      {s.rating && <span className="poster-rating">★ {s.rating}</span>}
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{s.name}</div>
                      <div className="poster-sub">{s.year || s.releaseDate?.slice(0, 4) || 'Dizi'}</div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </>
  );
});
