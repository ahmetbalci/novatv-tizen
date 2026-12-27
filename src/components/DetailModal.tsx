import { logTv } from '../services/tvDiagnostics';
import { focusAndReveal } from '../hooks/useRemoteControl';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Heart, Play, RotateCcw, Sparkles, Star, Users, X } from 'lucide-react';
import type {
  IptvAccount,
  PlayableItem,
  SeriesDetail,
  SeriesEpisode,
  SeriesItem,
  VodMovie,
  WatchProgress,
} from '../types/iptv';
import {
  buildSeriesEpisodeStreamUrl,
  buildVodStreamUrl,
  fetchSeriesDetail,
  fetchVodDetail,
} from '../services/xtreamApi';
import {
  fetchCastBatch,
  getActorInitials,
  getCachedActorPortrait,
  parseCastNames,
  prefetchActorProfile,
  rememberMovieCast,
} from '../services/actorService';
import { setCachedPoster } from '../services/posterEnricher';
import { TrailerButton } from './TrailerButton';
import { SmartImage } from './SmartImage';

interface DetailModalProps {
  playerActive: boolean;
  account: IptvAccount;
  useDevProxy: boolean;
  movie?: VodMovie | null;
  series?: SeriesItem | null;
  similarMovies?: VodMovie[];
  similarSeries?: SeriesItem[];
  progressMap: Record<string, WatchProgress>;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onSelectActor?: (actorName: string) => void;
  onSelectSimilarMovie?: (movie: VodMovie) => void;
  onSelectSimilarSeries?: (series: SeriesItem) => void;
  onPlay: (item: PlayableItem) => void;
  onClose: () => void;
}

const CastCard = React.memo<{
  name: string;
  photoUrl?: string;
  onFocusActor?: (name: string) => void;
  onSelect?: (name: string) => void;
}>(({ name, photoUrl, onFocusActor, onSelect }) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [photoUrl]);

  return (
    <button
      type="button"
      data-focusable="true"
      className="cast-card"
      onFocus={() => onFocusActor?.(name)}
      onMouseEnter={() => onFocusActor?.(name)}
      onClick={() => onSelect?.(name)}
    >
      <div className="cast-avatar">
        {photoUrl && !imgFailed ? (
          <img
            src={photoUrl}
            alt={name}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
          />
        ) : (
          getActorInitials(name)
        )}
      </div>
      <span className="cast-name">{name}</span>
    </button>
  );
});

function formatMin(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const DetailModal: React.FC<DetailModalProps> = ({
  playerActive,
  account,
  useDevProxy,
  movie,
  series,
  similarMovies = [],
  similarSeries = [],
  progressMap,
  isFavorite,
  onToggleFavorite,
  onSelectActor,
  onSelectSimilarMovie,
  onSelectSimilarSeries,
  onPlay,
  onClose,
}) => {
  const [movieInfo, setMovieInfo] = useState<VodMovie | null>(movie || null);
  const [seriesDetail, setSeriesDetail] = useState<SeriesDetail | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [loading, setLoading] = useState(true);
  const [slow, setSlow] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const modalCardRef = useRef<HTMLDivElement | null>(null);

  // Preserve & restore exact triggering card focus when DetailModal closes
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const focusPrimary = () => {
      const card = modalCardRef.current;
      if (!card) return;
      const primary =
        card.querySelector<HTMLElement>('.btn-primary[data-focusable="true"]') ||
        card.querySelector<HTMLElement>('[data-focusable="true"]');
      primary?.focus({ preventScroll: true });
    };
    const raf = requestAnimationFrame(focusPrimary);

    return () => {
      cancelAnimationFrame(raf);
      if (previouslyFocused && previouslyFocused.isConnected) {
        requestAnimationFrame(() => {
          if (previouslyFocused.isConnected && !document.querySelector('[data-focus-scope]')) {
            focusAndReveal(previouslyFocused);
          }
        });
      }
    };
  }, []);

  // For series, once episodes finish loading and primary play button renders, focus it cleanly
  useEffect(() => {
    if (!loading && seriesDetail && modalCardRef.current &&
        !document.querySelector('[data-focus-scope="trailer"]')) {
      const active = document.activeElement as HTMLElement | null;
      if (!active || !modalCardRef.current.contains(active) || active.getAttribute('title') === 'Kapat (Geri)') {
        const primary = modalCardRef.current.querySelector<HTMLElement>('.btn-primary[data-focusable="true"]');
        primary?.focus({ preventScroll: true });
      }
    }
  }, [loading, seriesDetail]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setSlow(false);
    setFailed(false);
    const timer = setTimeout(() => { if (!cancelled) setSlow(true); }, 350);
    if (modalCardRef.current) modalCardRef.current.scrollTop = 0;
    if (movie) {
      setMovieInfo(movie);
      setSeriesDetail(null);
      fetchVodDetail(account, movie, useDevProxy)
        .then((full) => {
          if (!cancelled) {
            setMovieInfo(full);
            if (full.cast) rememberMovieCast(movie.id, full.cast);
            if (full.streamIcon || full.backdrop) {
              setCachedPoster(account.id, 'movie', movie.id, full.streamIcon || full.backdrop || '');
            }
          }
        })
        .catch(() => {
          if (!cancelled) {
            logTv('detail-error');
            setFailed(true);
          }
        })
        .finally(() => {
          clearTimeout(timer);
          if (!cancelled) setLoading(false);
        });
    } else if (series) {
      setMovieInfo(null);
      setSeriesDetail(null);
      fetchSeriesDetail(account, series, useDevProxy)
        .then((detail) => {
          if (!cancelled) {
            setSeriesDetail(detail);
            if (detail.info.cover || detail.info.backdrop) {
              setCachedPoster(
                account.id,
                'series',
                series.id,
                detail.info.cover || detail.info.backdrop || ''
              );
            }
            if (detail.seasons.length > 0) {
              // Auto-select the season where user last watched an episode!
              let bestSeason = detail.seasons[0];
              let latestUpdate = 0;
              for (let sIdx = 0; sIdx < detail.seasons.length; sIdx++) {
                const sNum = detail.seasons[sIdx];
                const eps = detail.episodes[sNum] || [];
                for (let eIdx = 0; eIdx < eps.length; eIdx++) {
                  const ep = eps[eIdx];
                  const p = progressMap[`series:${detail.info.id}:s${ep.seasonNum}e${ep.episodeNum}`];
                  if (p && p.updatedAt > latestUpdate) {
                    latestUpdate = p.updatedAt;
                    if (p.completed) {
                      if (eIdx + 1 < eps.length) bestSeason = sNum;
                      else if (sIdx + 1 < detail.seasons.length) bestSeason = detail.seasons[sIdx + 1];
                      else bestSeason = sNum;
                    } else {
                      bestSeason = sNum;
                    }
                  }
                }
              }
              setSelectedSeason(bestSeason);
            }
          }
        })
        .catch(() => {
          if (!cancelled) {
            logTv('detail-error');
            setFailed(true);
          }
        })
        .finally(() => {
          clearTimeout(timer);
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      clearTimeout(timer);
      cancelled = true;
    };
  }, [account, movie, series, useDevProxy, retry]);

  const title = movieInfo?.name || seriesDetail?.info.name || series?.name || '';
  const backdrop =
    movieInfo?.backdrop ||
    movieInfo?.streamIcon ||
    seriesDetail?.info.backdrop ||
    seriesDetail?.info.cover ||
    series?.backdrop ||
    series?.cover;
  const poster = movieInfo?.streamIcon || seriesDetail?.info.cover || series?.cover;
  const plot = movieInfo?.plot || seriesDetail?.info.plot || series?.plot;
  const rating = movieInfo?.rating || seriesDetail?.info.rating || series?.rating;
  const genre = movieInfo?.genre || seriesDetail?.info.genre || series?.genre;
  const cast = movieInfo?.cast || seriesDetail?.info.cast || series?.cast;
  const castNames = useMemo(() => parseCastNames(cast, 14), [cast]);
  const [castPhotos, setCastPhotos] = useState<Record<string, string>>({});
  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Fetch ALL cast portraits + QIDs in ONE single ~0.4s batch request!
  useEffect(() => {
    if (castNames.length === 0) {
      setCastPhotos({});
      return;
    }
    let cancelled = false;
    const initial: Record<string, string> = {};
    for (const n of castNames) {
      const c = getCachedActorPortrait(n);
      if (c) initial[n] = c;
    }
    setCastPhotos(initial);

    void fetchCastBatch(castNames).then((resolved) => {
      if (!cancelled) setCastPhotos((prev) => ({ ...prev, ...resolved }));
    });
    return () => {
      cancelled = true;
    };
  }, [castNames]);

  useEffect(() => {
    return () => {
      if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
    };
  }, []);

  const handleFocusActor = (name: string) => {
    if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
    prefetchTimerRef.current = setTimeout(() => prefetchActorProfile(name), 180);
  };

  const director = movieInfo?.director || seriesDetail?.info.director || series?.director;
  const year =
    movieInfo?.year ||
    seriesDetail?.info.releaseDate?.slice(0, 4) ||
    series?.releaseDate?.slice(0, 4);

  const movieKey = movieInfo ? `movie:${movieInfo.id}` : '';
  const movieProgress = movieKey ? progressMap[movieKey] : undefined;

  const buildEpisodePlayable = (
    ep: SeriesEpisode,
    allSeasonEps: SeriesEpisode[],
    epIndex: number
  ): PlayableItem => {
    const serInfo = seriesDetail?.info || series!;
    const key = `series:${serInfo.id}:s${ep.seasonNum}e${ep.episodeNum}`;
    const prog = progressMap[key];
    const nextEp = allSeasonEps[epIndex + 1];
    const nextPlayable: PlayableItem | undefined = nextEp
      ? {
          key: `series:${serInfo.id}:s${nextEp.seasonNum}e${nextEp.episodeNum}`,
          id: nextEp.id,
          kind: 'series',
          title: serInfo.name,
          subtitle: `S${nextEp.seasonNum} B${nextEp.episodeNum} • ${nextEp.title}`,
          poster: serInfo.cover,
          backdrop: nextEp.cover || serInfo.backdrop,
          url: buildSeriesEpisodeStreamUrl(account, nextEp),
          seriesId: serInfo.id,
          seasonNum: nextEp.seasonNum,
          episodeNum: nextEp.episodeNum,
          duration: nextEp.durationSecs,
        }
      : undefined;

    return {
      key,
      id: ep.id,
      kind: 'series',
      title: serInfo.name,
      subtitle: `S${ep.seasonNum} B${ep.episodeNum} • ${ep.title}`,
      poster: serInfo.cover,
      backdrop: ep.cover || serInfo.backdrop,
      url: buildSeriesEpisodeStreamUrl(account, ep),
      seriesId: serInfo.id,
      seasonNum: ep.seasonNum,
      episodeNum: ep.episodeNum,
      resumePosition: prog && !prog.completed ? prog.position : 0,
      duration: ep.durationSecs,
      nextEpisode: nextPlayable,
    };
  };

  const handlePlayMovie = (fromStart: boolean) => {
    if (!movieInfo) return;
    onPlay({
      key: `movie:${movieInfo.id}`,
      id: movieInfo.id,
      kind: 'movie',
      title: movieInfo.name,
      subtitle: [movieInfo.year, movieInfo.genre].filter(Boolean).join(' • '),
      poster: movieInfo.streamIcon,
      backdrop: movieInfo.backdrop || movieInfo.streamIcon,
      url: buildVodStreamUrl(account, movieInfo),
      resumePosition: !fromStart && movieProgress && !movieProgress.completed ? movieProgress.position : 0,
    });
  };

  const seasonEpisodes = seriesDetail?.episodes[selectedSeason] || [];

  // Smart Series Resume: find most recently watched episode (resume it, or jump to the next episode if completed!)
  const smartSeriesTarget = useMemo(() => {
    if (!seriesDetail || seriesDetail.seasons.length === 0) return null;
    type FlatEp = { seasonNum: number; ep: SeriesEpisode; seasonEps: SeriesEpisode[]; epIdx: number };
    const flat: FlatEp[] = [];
    for (const sNum of seriesDetail.seasons) {
      const eps = seriesDetail.episodes[sNum] || [];
      eps.forEach((ep, epIdx) => flat.push({ seasonNum: sNum, ep, seasonEps: eps, epIdx }));
    }
    if (flat.length === 0) return null;

    let bestIdx = -1;
    let latestUpdate = 0;
    let bestProg: WatchProgress | null = null;
    for (let i = 0; i < flat.length; i++) {
      const f = flat[i];
      const p = progressMap[`series:${seriesDetail.info.id}:s${f.ep.seasonNum}e${f.ep.episodeNum}`];
      if (p && p.updatedAt > latestUpdate) {
        latestUpdate = p.updatedAt;
        bestIdx = i;
        bestProg = p;
      }
    }

    if (bestIdx >= 0 && bestProg) {
      if (!bestProg.completed && bestProg.position > 15) {
        const cur = flat[bestIdx];
        return {
          ...cur,
          label: `S${cur.ep.seasonNum} B${cur.ep.episodeNum}'ten Devam Et (${formatMin(bestProg.position)})`,
        };
      }
      if (bestProg.completed && bestIdx + 1 < flat.length) {
        const nxt = flat[bestIdx + 1];
        return {
          ...nxt,
          label: `S${nxt.ep.seasonNum} B${nxt.ep.episodeNum}'i Oynat`,
        };
      }
    }

    const first = seasonEpisodes[0];
    if (!first) return null;
    return {
      seasonNum: selectedSeason,
      ep: first,
      seasonEps: seasonEpisodes,
      epIdx: 0,
      label: `${selectedSeason}. Sezon 1. Bölümü Oynat`,
    };
  }, [seriesDetail, progressMap, seasonEpisodes, selectedSeason]);

  return (
    <div
      className="modal-backdrop"
      data-focus-scope="modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={modalCardRef} className="modal-card">
        <button
          type="button"
          data-focusable="true"
          className="btn btn-ghost"
          style={{
            position: 'absolute',
            top: 20,
            right: 20,
            zIndex: 10,
            width: 44,
            height: 44,
            padding: 0,
            borderRadius: '50%',
            background: 'rgba(0,0,0,0.65)',
          }}
          onClick={onClose}
          title="Kapat (Geri)"
        >
          <X size={20} />
        </button>

        <div className="modal-hero" style={{ backgroundColor: '#141724', overflow: 'hidden' }}>
          <SmartImage
            src={backdrop}
            alt={title}
            variant="backdrop"
            className="hero-bg-img"
            fallback={null}
          />
          <div className="modal-hero-scrim" />
          {poster && (
            <SmartImage
              src={poster}
              alt={title}
              variant="poster"
              style={{
                width: 170,
                height: 250,
                objectFit: 'cover',
                borderRadius: 14,
                position: 'relative',
                zIndex: 2,
                boxShadow: '0 16px 40px rgba(0,0,0,0.75)',
                border: '1px solid rgba(255,255,255,0.14)',
              }}
              fallback={null}
            />
          )}
          <div style={{ position: 'relative', zIndex: 2, flex: 1 }}>
            <div className="hero-badges">
              <span className="badge badge-accent">{movieInfo ? 'FİLM' : 'DİZİ'}</span>
              {rating && (
                <span className="badge badge-gold">
                  <Star size={13} fill="currentColor" /> {rating}
                </span>
              )}
              {year && <span className="badge">{year}</span>}
              {movieInfo?.duration && <span className="badge">{movieInfo.duration}</span>}
              {genre && <span className="badge">{genre}</span>}
            </div>

            <h2 style={{ margin: '0 0 12px', fontSize: 38, fontWeight: 800 }}>{title}</h2>

            {plot && (
              <p style={{ margin: '0 0 22px', fontSize: 17, lineHeight: 1.55, color: '#d6dae6' }}>
                {plot}
              </p>
            )}

            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              {movieInfo && (
                <>
                  <button
                    type="button"
                    data-focusable="true"
                    className="btn btn-primary"
                    onClick={() => handlePlayMovie(false)}
                  >
                    <Play size={18} fill="currentColor" />
                    {movieProgress && !movieProgress.completed && movieProgress.position > 15
                      ? `Devam Et (${formatMin(movieProgress.position)})`
                      : 'Şimdi Oynat'}
                  </button>
                  {movieProgress && movieProgress.position > 15 && (
                    <button
                      type="button"
                      data-focusable="true"
                      className="btn btn-ghost"
                      onClick={() => handlePlayMovie(true)}
                    >
                      <RotateCcw size={17} /> Baştan Başlat
                    </button>
                  )}
                </>
              )}

              {smartSeriesTarget && (
                <button
                  type="button"
                  data-focusable="true"
                  className="btn btn-primary"
                  onClick={() =>
                    onPlay(
                      buildEpisodePlayable(
                        smartSeriesTarget.ep,
                        smartSeriesTarget.seasonEps,
                        smartSeriesTarget.epIdx
                      )
                    )
                  }
                >
                  <Play size={18} fill="currentColor" />
                  {smartSeriesTarget.label}
                </button>
              )}

              {!playerActive && (
                <TrailerButton
                  key={movie ? 'film-' + movie.id : 'series-' + series?.id}
                  title={title}
                  year={year || series?.year}
                  series={!!series}
                  loading={loading}
                  trailer={movieInfo?.trailer || seriesDetail?.info.trailer || series?.trailer}
                />
              )}

              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost"
                onClick={onToggleFavorite}
              >
                <Heart
                  size={18}
                  color={isFavorite ? '#ff2a3c' : '#ffffff'}
                  fill={isFavorite ? '#ff2a3c' : 'none'}
                />
                {isFavorite ? 'Listemde' : 'Listeme Ekle'}
              </button>
            </div>
          </div>
        </div>

        <div className="modal-body">
          {director && (
            <div
              style={{
                marginBottom: 22,
                padding: '14px 18px',
                borderRadius: 12,
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid var(--border-subtle)',
                fontSize: 15,
              }}
            >
              <span style={{ color: 'var(--text-muted)' }}>Yönetmen: </span>
              <strong>{director}</strong>
            </div>
          )}

          {failed && (
            <button type="button" className="btn btn-ghost" data-focusable="true" onClick={() => setRetry(n => n + 1)}>
              Detaylar alınamadı. Tekrar dene
            </button>
          )}
          {loading && slow && series && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: 20 }}>
              <div className="spinner" />
              <span style={{ color: 'var(--text-secondary)' }}>Bölümler alınıyor…</span>
            </div>
          )}

          {!loading && seriesDetail && (
            <div>
              <div className="season-tabs">
                {seriesDetail.seasons.map((sNum) => (
                  <button
                    key={sNum}
                    type="button"
                    data-focusable="true"
                    className={`chip-btn ${selectedSeason === sNum ? 'active' : ''}`}
                    onClick={() => setSelectedSeason(sNum)}
                  >
                    {sNum}. Sezon ({(seriesDetail.episodes[sNum] || []).length} Bölüm)
                  </button>
                ))}
              </div>

              <div className="episode-grid">
                {seasonEpisodes.map((ep, idx) => {
                  const epKey = `series:${seriesDetail.info.id}:s${ep.seasonNum}e${ep.episodeNum}`;
                  const prog = progressMap[epKey];
                  const pct =
                    prog && prog.duration > 0
                      ? Math.min(100, (prog.position / prog.duration) * 100)
                      : 0;

                  return (
                    <button
                      key={ep.id}
                      type="button"
                      data-focusable="true"
                      className="episode-card"
                      onClick={() => onPlay(buildEpisodePlayable(ep, seasonEpisodes, idx))}
                    >
                      <div style={{ position: 'relative' }}>
                        <SmartImage
                          src={ep.cover}
                          alt={ep.title}
                          variant="backdrop"
                          className="episode-thumb"
                          fallback={
                            <div
                              className="episode-thumb"
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontWeight: 700,
                              }}
                            >
                              B{ep.episodeNum}
                            </div>
                          }
                        />
                        {pct > 2 && !prog?.completed && (
                          <div className="progress-track" style={{ borderRadius: 4 }}>
                            <div className="progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                        )}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontWeight: 700,
                            fontSize: 14,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                          }}
                        >
                          <span>
                            {ep.episodeNum}. {ep.title}
                          </span>
                          {prog?.completed && <CheckCircle2 size={15} color="#22c55e" />}
                        </div>
                        {ep.duration && (
                          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
                            {ep.duration}
                          </div>
                        )}
                        {ep.plot && (
                          <div
                            style={{
                              fontSize: 12,
                              color: 'var(--text-secondary)',
                              marginTop: 5,
                              display: '-webkit-box',
                              WebkitLineClamp: 2,
                              WebkitBoxOrient: 'vertical',
                              overflow: 'hidden',
                            }}
                          >
                            {ep.plot}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {/* Netflix "More Like This" (Similar Movies / Series) */}
          {movieInfo && similarMovies.length > 0 && onSelectSimilarMovie && (
            <div style={{ marginTop: 28 }}>
              <h3
                style={{
                  margin: '0 0 14px',
                  fontSize: 18,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <Sparkles size={18} color="#ff2a3c" /> Bunları da Beğenebilirsin
              </h3>
              <div className="rail-row" style={{ padding: '6px 2px 12px' }}>
                {similarMovies.map((sim) => (
                  <button
                    key={sim.id}
                    type="button"
                    data-focusable="true"
                    className="poster-card cinematic"
                    style={{ width: 162 }}
                    onClick={() => onSelectSimilarMovie(sim)}
                  >
                    <div className="poster-thumb">
                      <SmartImage
                        src={sim.streamIcon}
                        secondarySrc={sim.backdrop}
                        alt={sim.name}
                        variant="poster"
                      />
                      <div className="poster-scrim" />
                      {sim.rating && <span className="poster-rating">★ {sim.rating}</span>}
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{sim.name}</div>
                      <div className="poster-sub">{sim.year || sim.categoryName || 'Film'}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {series && similarSeries.length > 0 && onSelectSimilarSeries && (
            <div style={{ marginTop: 28 }}>
              <h3
                style={{
                  margin: '0 0 14px',
                  fontSize: 18,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <Sparkles size={18} color="#ff2a3c" /> Bunları da Beğenebilirsin
              </h3>
              <div className="rail-row" style={{ padding: '6px 2px 12px' }}>
                {similarSeries.map((sim) => (
                  <button
                    key={sim.id}
                    type="button"
                    data-focusable="true"
                    className="poster-card cinematic"
                    style={{ width: 162 }}
                    onClick={() => onSelectSimilarSeries(sim)}
                  >
                    <div className="poster-thumb">
                      <SmartImage
                        src={sim.cover}
                        secondarySrc={sim.backdrop}
                        alt={sim.name}
                        variant="poster"
                      />
                      <div className="poster-scrim" />
                      {sim.rating && <span className="poster-rating">★ {sim.rating}</span>}
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{sim.name}</div>
                      <div className="poster-sub">
                        {sim.year || sim.releaseDate?.slice(0, 4) || sim.categoryName || 'Dizi'}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
          {/* Interactive Cast Footer Strip — click any actor to browse their IPTV movies & series! */}
          {castNames.length > 0 && (
            <div
              style={{
                marginTop: 28,
                paddingTop: 22,
                borderTop: '1px solid var(--border-subtle)',
              }}
            >
              <h3
                style={{
                  margin: '0 0 12px',
                  fontSize: 20,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <Users size={19} color="#ff2a3c" /> Oyuncular
                <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--text-secondary)' }}>
                  (IPTV&apos;deki diğer filmlerini görmek için seç)
                </span>
              </h3>
              <div className="cast-rail">
                {castNames.map((actor) => (
                  <CastCard
                    key={actor}
                    name={actor}
                    photoUrl={castPhotos[actor]}
                    onFocusActor={handleFocusActor}
                    onSelect={onSelectActor}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
