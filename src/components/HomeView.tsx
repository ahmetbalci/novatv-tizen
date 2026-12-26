import { keepTop } from '../services/ranking';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clapperboard,
  Clock,
  Film,
  Flame,
  Heart,
  Info,
  Play,
  Sparkles,
  Star,
  Tv,
} from 'lucide-react';
import type {
  CatalogBundle,
  FavoriteItem,
  IptvAccount,
  LiveChannel,
  NavSection,
  PlayableItem,
  SeriesItem,
  VodMovie,
  WatchProgress,
} from '../types/iptv';
import { getCachedPoster, resolvePosterFromDetail } from '../services/posterEnricher';
import { ChannelBadgeFallback, SmartImage } from './SmartImage';

interface HomeViewProps {
  account: IptvAccount;
  useDevProxy: boolean;
  catalog: CatalogBundle;
  continueWatching: WatchProgress[];
  watchHistory: WatchProgress[];
  favorites: FavoriteItem[];
  progressMap: Record<string, WatchProgress>;
  onPlayItem: (item: PlayableItem) => void;
  onPlayLive: (channel: LiveChannel) => void;
  onOpenMovie: (movie: VodMovie) => void;
  onOpenSeries: (series: SeriesItem) => void;
  onNavigate: (section: NavSection) => void;
}

type SpotlightEntry =
  | { kind: 'movie'; item: VodMovie }
  | { kind: 'series'; item: SeriesItem };

const RE_YEAR = /\b(19\d\d|20\d\d)\b/;
const RE_UHD = /\b(4k|uhd|2160p|hdr)\b/i;

function quickYear(item: VodMovie | SeriesItem): number {
  const direct = Number(item.year || (item.releaseDate ? item.releaseDate.slice(0, 4) : 0));
  if (direct >= 1900 && direct <= 2030) return direct;
  const m = RE_YEAR.exec(item.name);
  return m ? Number(m[1]) : 0;
}

function quickRating(item: VodMovie | SeriesItem): number {
  if (item.ratingNum && item.ratingNum > 0) return item.ratingNum;
  const n = Number(item.rating);
  return Number.isFinite(n) ? n : 0;
}

function quickAdded(item: VodMovie | SeriesItem): number {
  if (item.addedTimestamp && item.addedTimestamp > 0) return item.addedTimestamp;
  if ('added' in item && item.added) return Number(item.added) || 0;
  if ('lastModified' in item && item.lastModified) return Number(item.lastModified) || 0;
  return 0;
}

function isUhdItem(item: VodMovie | SeriesItem): boolean {
  return RE_UHD.test(item.name) || (item.categoryName ? RE_UHD.test(item.categoryName) : false);
}

function formatRemaining(pos: number, dur: number): string {
  if (!dur || dur <= 0) return '';
  const leftMin = Math.max(1, Math.round((dur - pos) / 60));
  return `${leftMin} dk kaldı`;
}

const homeCache = new WeakMap<CatalogBundle, ReturnType<typeof curate>>();

function curate(catalog: CatalogBundle) {
  type Ranked<T> = { item: T; year: number; added: number; rating: number };
  type TopEntry = { entry: SpotlightEntry; score: number };
  const recent = (a: Ranked<unknown>, b: Ranked<unknown>) => b.year - a.year || b.added - a.added;
  const quality = (a: Ranked<unknown>, b: Ranked<unknown>) => b.year - a.year || b.rating - a.rating;
  const score = (a: TopEntry, b: TopEntry) => b.score - a.score;
  const topPool: TopEntry[] = [];
  const movies: Ranked<VodMovie>[] = [];
  const series: Ranked<SeriesItem>[] = [];
  const uhd: Ranked<VodMovie>[] = [];
  const rank = <T extends SeriesItem | VodMovie>(item: T) => ({
    item, year: quickYear(item), rating: quickRating(item), added: quickAdded(item),
  });
  const spotlight = (entry: SpotlightEntry, year: number, rating: number) => {
    if (rating < 6.8 && year < 2024) return;
    keepTop(topPool, {
      entry, score: rating * 10 + (year >= 2024 ? 14 : year >= 2022 ? 6 : 0) + (entry.item.backdrop ? 4 : 0),
    }, 10, score);
  };
  for (const item of catalog.vodMovies) {
    const row = rank(item);
    keepTop(movies, row, 18, recent);
    if (isUhdItem(item)) keepTop(uhd, row, 16, quality);
    if (item.backdrop || item.streamIcon) spotlight({ kind: 'movie', item }, row.year, row.rating);
  }
  for (const item of catalog.seriesList) {
    const row = rank(item);
    keepTop(series, row, 18, recent);
    if (item.backdrop || item.cover) spotlight({ kind: 'series', item }, row.year, row.rating);
  }
  const newestMovies = movies.map(row => row.item);
  const newestSeries = series.map(row => row.item);
  const uhdMovies = uhd.map(row => row.item);
  const top10 = topPool.slice(0, 10).map((x) => x.entry);

  const initialHero: SpotlightEntry | null =
    top10[0] ||
    (newestMovies[0] ? { kind: 'movie', item: newestMovies[0] } : null) ||
    (newestSeries[0] ? { kind: 'series', item: newestSeries[0] } : null);

  return {
    initialHero,
    top10,
    newestMovies,
    newestSeries,
    uhdMovies,
    topLive: catalog.liveChannels.slice(0, 16),
  };
}

export const HomeView = React.memo((props: HomeViewProps) => {
  const { account, catalog, onOpenMovie, onOpenSeries, onNavigate } = props;

  const curated = useMemo(() => {
    const cached = homeCache.get(catalog);
    if (cached) return cached;
    const rows = curate(catalog);
    homeCache.set(catalog, rows);
    return rows;
  }, [catalog]);

  const [spotlight, setSpotlight] = useState<SpotlightEntry | null>(curated.initialHero);
  const spotlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const heroRef = useRef<HTMLElement>(null);
  const pending = useRef<SpotlightEntry | null>(null);
  const showPreview = useCallback(() => {
    const entry = pending.current;
    const section = heroRef.current;
    if (!entry || !section || document.hidden || document.querySelector('[data-focus-scope]')) return;
    if (section.getBoundingClientRect().bottom <= 0) return;
    pending.current = null;
    setSpotlight(prev => prev?.kind === entry.kind && prev.item.id === entry.item.id ? prev : entry);
  }, []);

  useEffect(() => {
    setSpotlight(curated.initialHero);
    pending.current = null;
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) showPreview();
    });
    if (heroRef.current) observer?.observe(heroRef.current);
    return () => {
      observer?.disconnect();
      if (spotlightTimerRef.current) clearTimeout(spotlightTimerRef.current);
    };
  }, [curated, showPreview]);

  const previewSpotlight = useCallback((entry: SpotlightEntry) => {
    if (spotlightTimerRef.current) clearTimeout(spotlightTimerRef.current);
    pending.current = entry;
    spotlightTimerRef.current = setTimeout(showPreview, 320);
  }, [showPreview]);

  const hero = spotlight || curated.initialHero;
  const heroKey = hero ? `${hero.kind}:${hero.item.id}` : 'none';
  const heroYear = hero
    ? hero.kind === 'movie'
      ? hero.item.year || (quickYear(hero.item) || undefined)
      : hero.item.releaseDate?.slice(0, 4) || (quickYear(hero.item) || undefined)
    : undefined;
  const heroUhd = hero ? isUhdItem(hero.item) : false;

  return (
    <div>
      {hero && (
        <section className="hero-section" ref={heroRef} onFocus={showPreview}>
          <SmartImage
            key={heroKey}
            src={
              hero.kind === 'movie'
                ? hero.item.backdrop ||
                  getCachedPoster(account.id, 'movie', hero.item.id) ||
                  hero.item.streamIcon
                : hero.item.backdrop ||
                  getCachedPoster(account.id, 'series', hero.item.id) ||
                  hero.item.cover
            }
            alt={hero.item.name}
            variant="backdrop"
            className="hero-bg-img"
            fallback={null}
          />
          <div className="hero-scrim" />
          <div className="hero-content">
            <div className="hero-badges">
              <span className="badge badge-accent">
                {hero.kind === 'movie' ? 'ÖNE ÇIKAN FİLM' : 'ÖNE ÇIKAN DİZİ'}
              </span>
              {heroUhd && <span className="badge">4K HDR</span>}
              {hero.item.rating && (
                <span className="badge badge-gold">
                  <Star size={13} fill="currentColor" /> {hero.item.rating}
                </span>
              )}
              {heroYear && <span className="badge">{heroYear}</span>}
              {hero.item.genre && <span className="badge">{hero.item.genre}</span>}
            </div>

            <h1 className="hero-title">{hero.item.name}</h1>

            <p className="hero-plot">
              {hero.item.plot ||
                '4K OLED sinema deneyimi, çoklu ses (dublaj) ve gelişmiş altyazı kontrolüyle hemen izle.'}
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

      <HomeRails {...props} curated={curated} previewSpotlight={previewSpotlight} />
    </div>
  );
});

// Changing the hero must leave the poster rows and their image callbacks alone.
const HomeRails = React.memo(({
  account,
  useDevProxy,
  catalog,
  continueWatching,
  watchHistory,
  favorites,
  progressMap,
  onPlayItem,
  onPlayLive,
  onOpenMovie,
  onOpenSeries,
  onNavigate,
  curated,
  previewSpotlight,
}: HomeViewProps & {
  curated: ReturnType<typeof curate>;
  previewSpotlight: (entry: SpotlightEntry) => void;
}) => {
  const renderMovieCard = (movie: VodMovie, extraClass = '') => {
    const prog = progressMap[`movie:${movie.id}`];
    const pct =
      prog && !prog.completed && prog.duration > 0
        ? Math.min(100, Math.max(4, (prog.position / prog.duration) * 100))
        : 0;
    const uhd = isUhdItem(movie);

    return (
      <button
        key={movie.id}
        type="button"
        data-focusable="true"
        className={`poster-card cinematic ${extraClass}`.trim()}
        onFocus={() => previewSpotlight({ kind: 'movie', item: movie })}
        onClick={() => onOpenMovie(movie)}
      >
        <div className="poster-thumb">
          <SmartImage
            src={getCachedPoster(account.id, 'movie', movie.id) || movie.streamIcon}
            secondarySrc={movie.backdrop}
            onRecoverSrc={() => resolvePosterFromDetail(account, useDevProxy, 'movie', movie)}
            alt={movie.name}
            variant="poster"
          />
          <div className="poster-scrim" />
          {uhd && <span className="poster-uhd-badge">4K UHD</span>}
          {movie.rating && <span className="poster-rating">★ {movie.rating}</span>}
          {prog?.completed && (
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
            {movie.year || quickYear(movie) || movie.categoryName || 'Film'}
          </div>
        </div>
      </button>
    );
  };

  const renderSeriesCard = (ser: SeriesItem, extraClass = '') => {
    const uhd = isUhdItem(ser);
    return (
      <button
        key={ser.id}
        type="button"
        data-focusable="true"
        className={`poster-card cinematic ${extraClass}`.trim()}
        onFocus={() => previewSpotlight({ kind: 'series', item: ser })}
        onClick={() => onOpenSeries(ser)}
      >
        <div className="poster-thumb">
          <SmartImage
            src={getCachedPoster(account.id, 'series', ser.id) || ser.cover}
            secondarySrc={ser.backdrop}
            onRecoverSrc={() => resolvePosterFromDetail(account, useDevProxy, 'series', ser)}
            alt={ser.name}
            variant="poster"
          />
          <div className="poster-scrim" />
          {uhd && <span className="poster-uhd-badge">4K UHD</span>}
          {ser.rating && <span className="poster-rating">★ {ser.rating}</span>}
        </div>
        <div className="poster-meta">
          <div className="poster-title">{ser.name}</div>
          <div className="poster-sub">
            {ser.year || ser.releaseDate?.slice(0, 4) || quickYear(ser) || ser.categoryName || 'Dizi'}
          </div>
        </div>
      </button>
    );
  };

  return (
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
                      <SmartImage
                        src={entry.item.backdrop || entry.item.poster}
                        alt={entry.item.title}
                        variant="backdrop"
                      />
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
                  className="poster-card cinematic"
                  onFocus={() => {
                    if (fav.kind === 'movie' && fav.movie) {
                      previewSpotlight({ kind: 'movie', item: fav.movie });
                    } else if (fav.kind === 'series' && fav.series) {
                      previewSpotlight({ kind: 'series', item: fav.series });
                    }
                  }}
                  onClick={() => {
                    if (fav.kind === 'live' && fav.live) onPlayLive(fav.live);
                    else if (fav.kind === 'movie' && fav.movie) onOpenMovie(fav.movie);
                    else if (fav.kind === 'series' && fav.series) onOpenSeries(fav.series);
                  }}
                >
                  <div className="poster-thumb">
                    <SmartImage src={fav.poster} alt={fav.title} variant="poster" />
                    <div className="poster-scrim" />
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

        {/* Netflix Signature Top 10 Rail */}
        {curated.top10.length >= 3 && (
          <section>
            <div className="rail-header">
              <h2 className="rail-title">
                <Flame size={21} color="#ff2a3c" /> Bugün Öne Çıkan Top 10
              </h2>
            </div>
            <div className="rail-row" style={{ gap: 22 }}>
              {curated.top10.map((entry, idx) => (
                <div key={`top10-${entry.kind}-${entry.item.id}`} className="top10-item">
                  <span className="top10-rank">{idx + 1}</span>
                  {entry.kind === 'movie'
                    ? renderMovieCard(entry.item)
                    : renderSeriesCard(entry.item)}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Yeni Çıkan Filmler */}
        {curated.newestMovies.length > 0 && (
          <section>
            <div className="rail-header">
              <h2 className="rail-title">
                <Film size={20} color="#ff2a3c" /> Yeni Çıkan Filmler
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
              {curated.newestMovies.map((movie) => renderMovieCard(movie))}
            </div>
          </section>
        )}

        {/* Popüler & Yeni Diziler */}
        {curated.newestSeries.length > 0 && (
          <section>
            <div className="rail-header">
              <h2 className="rail-title">
                <Clapperboard size={20} color="#ff2a3c" /> Yeni & Popüler Diziler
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
              {curated.newestSeries.map((ser) => renderSeriesCard(ser))}
            </div>
          </section>
        )}

        {/* 4K / UHD Sinema Seçkisi (OLED Showcase) */}
        {curated.uhdMovies.length >= 3 && (
          <section>
            <div className="rail-header">
              <h2 className="rail-title">
                <Sparkles size={20} color="#f5c518" /> 4K UHD Sinema Seçkisi
              </h2>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost btn-sm"
                onClick={() => onNavigate('movies')}
              >
                Tüm Filmler
              </button>
            </div>
            <div className="rail-row">
              {curated.uhdMovies.map((movie) => renderMovieCard(movie))}
            </div>
          </section>
        )}

        {/* Canlı TV Hızlı Erişim */}
        {curated.topLive.length > 0 && (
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
              {curated.topLive.map((ch) => (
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
                          style={{ width: '100%', height: '100%', fontSize: 22, borderRadius: 0 }}
                        />
                      }
                    />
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
                    <SmartImage
                      src={h.item.backdrop || h.item.poster}
                      alt={h.item.title}
                      variant="backdrop"
                    />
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
  );
});
