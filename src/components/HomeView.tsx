import React, { useMemo } from 'react';
import { Clapperboard, Clock, Film, Heart, Info, Play, Star, Tv } from 'lucide-react';
import type {
  CatalogBundle,
  FavoriteItem,
  LiveChannel,
  NavSection,
  PlayableItem,
  SeriesItem,
  VodMovie,
  WatchProgress,
} from '../types/iptv';

interface HomeViewProps {
  catalog: CatalogBundle;
  continueWatching: WatchProgress[];
  watchHistory: WatchProgress[];
  favorites: FavoriteItem[];
  onPlayItem: (item: PlayableItem) => void;
  onPlayLive: (channel: LiveChannel) => void;
  onOpenMovie: (movie: VodMovie) => void;
  onOpenSeries: (series: SeriesItem) => void;
  onNavigate: (section: NavSection) => void;
}

function formatRemaining(pos: number, dur: number): string {
  if (!dur || dur <= 0) return '';
  const leftMin = Math.max(1, Math.round((dur - pos) / 60));
  return `${leftMin} dk kaldı`;
}

export const HomeView: React.FC<HomeViewProps> = ({
  catalog,
  continueWatching,
  watchHistory,
  favorites,
  onPlayItem,
  onPlayLive,
  onOpenMovie,
  onOpenSeries,
  onNavigate,
}) => {
  const hero = useMemo(() => {
    const featuredMovie =
      catalog.vodMovies.find((m) => m.backdrop || m.streamIcon) || catalog.vodMovies[0];
    const featuredSeries =
      catalog.seriesList.find((s) => s.backdrop || s.cover) || catalog.seriesList[0];

    if (featuredSeries && featuredSeries.backdrop) {
      return { kind: 'series' as const, item: featuredSeries };
    }
    if (featuredMovie) {
      return { kind: 'movie' as const, item: featuredMovie };
    }
    if (featuredSeries) {
      return { kind: 'series' as const, item: featuredSeries };
    }
    return null;
  }, [catalog.vodMovies, catalog.seriesList]);

  const topMovies = useMemo(() => catalog.vodMovies.slice(0, 18), [catalog.vodMovies]);
  const topSeries = useMemo(() => catalog.seriesList.slice(0, 18), [catalog.seriesList]);
  const topLive = useMemo(() => catalog.liveChannels.slice(0, 16), [catalog.liveChannels]);

  return (
    <div>
      {hero && (
        <section className="hero-section">
          <div
            className="hero-bg"
            style={{
              backgroundImage: `url("${
                hero.kind === 'movie'
                  ? hero.item.backdrop || hero.item.streamIcon
                  : hero.item.backdrop || hero.item.cover
              }")`,
            }}
          />
          <div className="hero-scrim" />
          <div className="hero-content">
            <div className="hero-badges">
              <span className="badge badge-accent">
                {hero.kind === 'movie' ? 'ÖNE ÇIKAN FİLM' : 'ÖNE ÇIKAN DİZİ'}
              </span>
              {hero.item.rating && (
                <span className="badge badge-gold">
                  <Star size={13} fill="currentColor" /> {hero.item.rating}
                </span>
              )}
              {(hero.kind === 'movie' ? hero.item.year : hero.item.releaseDate?.slice(0, 4)) && (
                <span className="badge">
                  {hero.kind === 'movie' ? hero.item.year : hero.item.releaseDate?.slice(0, 4)}
                </span>
              )}
              {hero.item.genre && <span className="badge">{hero.item.genre}</span>}
            </div>

            <h1 className="hero-title">{hero.item.name}</h1>

            <p className="hero-plot">
              {hero.item.plot ||
                'Yüksek çözünürlüklü OLED sinema deneyimi, çoklu ses (dublaj) ve gelişmiş altyazı kontrolüyle hemen izle.'}
            </p>

            <div className="hero-actions">
              <button
                type="button"
                data-focusable="true"
                className="btn btn-primary"
                onClick={() =>
                  hero.kind === 'movie' ? onOpenMovie(hero.item) : onOpenSeries(hero.item)
                }
              >
                <Play size={19} fill="currentColor" />
                {hero.kind === 'movie' ? 'İzle / Detaylar' : 'Bölümleri Gör'}
              </button>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost"
                onClick={() => onNavigate(hero.kind === 'movie' ? 'movies' : 'series')}
              >
                <Info size={18} />
                Tüm {hero.kind === 'movie' ? 'Filmler' : 'Diziler'}
              </button>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost"
                onClick={() => onNavigate('live')}
              >
                <Tv size={18} />
                Canlı TV ({catalog.liveChannels.length})
              </button>
            </div>
          </div>
        </section>
      )}

      <div className="home-rails">
        {/* Kaldığın Yerden Devam Et */}
        {continueWatching.length > 0 && (
          <section>
            <div className="rail-header">
              <h2 className="rail-title">
                <Clock size={20} color="#ff2a3c" /> Kaldığın Yerden Devam Et
              </h2>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost btn-sm"
                onClick={() => onNavigate('favorites')}
              >
                Tümünü Yönet
              </button>
            </div>
            <div className="rail-row">
              {continueWatching.slice(0, 14).map((entry) => {
                const pct =
                  entry.duration > 0
                    ? Math.min(100, Math.max(3, (entry.position / entry.duration) * 100))
                    : 10;
                return (
                  <button
                    key={entry.key}
                    type="button"
                    data-focusable="true"
                    className="wide-card"
                    onClick={() =>
                      onPlayItem({
                        ...entry.item,
                        resumePosition: entry.position,
                      })
                    }
                  >
                    <div className="wide-thumb">
                      {entry.item.backdrop || entry.item.poster ? (
                        <img
                          src={entry.item.backdrop || entry.item.poster}
                          alt={entry.item.title}
                          loading="lazy"
                        />
                      ) : (
                        <div className="poster-fallback">{entry.item.title}</div>
                      )}
                      <span className="poster-kind-badge">
                        {entry.item.kind === 'series' && entry.item.seasonNum
                          ? `S${entry.item.seasonNum} B${entry.item.episodeNum}`
                          : 'DEVAM ET'}
                      </span>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{entry.item.title}</div>
                      <div className="poster-sub">
                        {entry.item.subtitle || formatRemaining(entry.position, entry.duration)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Favorilerim */}
        {favorites.length > 0 && (
          <section>
            <div className="rail-header">
              <h2 className="rail-title">
                <Heart size={20} color="#ff2a3c" fill="#ff2a3c" /> Favorilerim
              </h2>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost btn-sm"
                onClick={() => onNavigate('favorites')}
              >
                Tüm Favoriler ({favorites.length})
              </button>
            </div>
            <div className="rail-row">
              {favorites.slice(0, 14).map((fav) => (
                <button
                  key={fav.key}
                  type="button"
                  data-focusable="true"
                  className="poster-card"
                  onClick={() => {
                    if (fav.kind === 'live' && fav.live) onPlayLive(fav.live);
                    else if (fav.kind === 'movie' && fav.movie) onOpenMovie(fav.movie);
                    else if (fav.kind === 'series' && fav.series) onOpenSeries(fav.series);
                  }}
                >
                  <div className="poster-thumb">
                    {fav.poster ? (
                      <img src={fav.poster} alt={fav.title} loading="lazy" />
                    ) : (
                      <div className="poster-fallback">{fav.title}</div>
                    )}
                    <span className="poster-kind-badge">
                      {fav.kind === 'live' ? 'CANLI' : fav.kind === 'movie' ? 'FİLM' : 'DİZİ'}
                    </span>
                    {fav.rating && <span className="poster-rating">★ {fav.rating}</span>}
                  </div>
                  <div className="poster-meta">
                    <div className="poster-title">{fav.title}</div>
                    <div className="poster-sub">{fav.year || 'Listemde'}</div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Canlı TV Hızlı Erişim */}
        {topLive.length > 0 && (
          <section>
            <div className="rail-header">
              <h2 className="rail-title">
                <Tv size={20} color="#ff2a3c" /> Canlı Kanallar
              </h2>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost btn-sm"
                onClick={() => onNavigate('live')}
              >
                Tüm Kanallar ({catalog.liveChannels.length})
              </button>
            </div>
            <div className="rail-row">
              {topLive.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  data-focusable="true"
                  className="wide-card"
                  onClick={() => onPlayLive(ch)}
                >
                  <div className="wide-thumb">
                    {ch.streamIcon ? (
                      <img src={ch.streamIcon} alt={ch.name} loading="lazy" />
                    ) : (
                      <div className="poster-fallback">{ch.name}</div>
                    )}
                    <span className="poster-kind-badge">CANLI • #{ch.num}</span>
                  </div>
                  <div className="poster-meta">
                    <div className="poster-title">{ch.name}</div>
                    <div className="poster-sub">{ch.categoryName || 'Canlı Yayın'}</div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Popüler Filmler */}
        {topMovies.length > 0 && (
          <section>
            <div className="rail-header">
              <h2 className="rail-title">
                <Film size={20} color="#ff2a3c" /> Filmler
              </h2>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost btn-sm"
                onClick={() => onNavigate('movies')}
              >
                Tüm Filmler ({catalog.vodMovies.length})
              </button>
            </div>
            <div className="rail-row">
              {topMovies.map((movie) => (
                <button
                  key={movie.id}
                  type="button"
                  data-focusable="true"
                  className="poster-card"
                  onClick={() => onOpenMovie(movie)}
                >
                  <div className="poster-thumb">
                    {movie.streamIcon ? (
                      <img src={movie.streamIcon} alt={movie.name} loading="lazy" />
                    ) : (
                      <div className="poster-fallback">{movie.name}</div>
                    )}
                    {movie.rating && <span className="poster-rating">★ {movie.rating}</span>}
                  </div>
                  <div className="poster-meta">
                    <div className="poster-title">{movie.name}</div>
                    <div className="poster-sub">
                      {movie.year || movie.categoryName || 'Film'}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Diziler */}
        {topSeries.length > 0 && (
          <section>
            <div className="rail-header">
              <h2 className="rail-title">
                <Clapperboard size={20} color="#ff2a3c" /> Diziler
              </h2>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost btn-sm"
                onClick={() => onNavigate('series')}
              >
                Tüm Diziler ({catalog.seriesList.length})
              </button>
            </div>
            <div className="rail-row">
              {topSeries.map((ser) => (
                <button
                  key={ser.id}
                  type="button"
                  data-focusable="true"
                  className="poster-card"
                  onClick={() => onOpenSeries(ser)}
                >
                  <div className="poster-thumb">
                    {ser.cover ? (
                      <img src={ser.cover} alt={ser.name} loading="lazy" />
                    ) : (
                      <div className="poster-fallback">{ser.name}</div>
                    )}
                    {ser.rating && <span className="poster-rating">★ {ser.rating}</span>}
                  </div>
                  <div className="poster-meta">
                    <div className="poster-title">{ser.name}</div>
                    <div className="poster-sub">
                      {ser.releaseDate?.slice(0, 4) || ser.categoryName || 'Dizi'}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Son İzlenenler */}
        {watchHistory.length > 0 && (
          <section>
            <div className="rail-header">
              <h2 className="rail-title">Son İzlenenler</h2>
            </div>
            <div className="rail-row">
              {watchHistory.slice(0, 12).map((h) => (
                <button
                  key={`hist-${h.key}`}
                  type="button"
                  data-focusable="true"
                  className="wide-card"
                  onClick={() => onPlayItem(h.item)}
                >
                  <div className="wide-thumb">
                    {h.item.backdrop || h.item.poster ? (
                      <img
                        src={h.item.backdrop || h.item.poster}
                        alt={h.item.title}
                        loading="lazy"
                      />
                    ) : (
                      <div className="poster-fallback">{h.item.title}</div>
                    )}
                    <span className="poster-kind-badge">
                      {h.item.kind === 'live' ? 'CANLI' : h.item.kind === 'movie' ? 'FİLM' : 'DİZİ'}
                    </span>
                  </div>
                  <div className="poster-meta">
                    <div className="poster-title">{h.item.title}</div>
                    <div className="poster-sub">{h.item.subtitle || 'Tekrar İzle'}</div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
