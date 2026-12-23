import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import type {
  CatalogBundle,
  FavoriteItem,
  IptvAccount,
  LiveChannel,
  NavSection,
  PlayableItem,
  PlayerSettings,
  SeriesDetail,
  SeriesItem,
  SubtitleStyle,
  VodMovie,
  WatchProgress,
} from './types/iptv';
import {
  loadAccounts,
  loadActiveAccountId,
  loadAllProgressMap,
  loadContinueWatching,
  loadFavorites,
  loadPlayerSettings,
  loadSubtitleStyle,
  loadWatchHistory,
  pushWatchHistory,
  removeContinueWatching,
  saveAccounts,
  saveActiveAccountId,
  savePlayerSettings,
  saveSubtitleStyle,
  saveWatchProgress,
  toggleFavorite,
} from './services/storage';
import { buildLiveStreamUrls, fetchSeriesDetail, loadCatalogForAccount } from './services/xtreamApi';
import { buildEpisodePlayable, buildMoviePlayable, episodeKey } from './services/episodes';
import { searchCatalog } from './services/search';
import { remoteClient } from './remote/remoteClient';
import type { AppCommand, RemoteResult, SearchKind } from './remote/protocol';
import { isTizenRuntime } from './services/urlParser';
import { useGlobalSpatialNavigation } from './hooks/useRemoteControl';
import { Sidebar } from './components/Sidebar';
import { HomeView } from './components/HomeView';
import { LiveTvView } from './components/LiveTvView';
import { MediaGridView } from './components/MediaGridView';
import { DetailModal } from './components/DetailModal';
import { FavoritesView } from './components/FavoritesView';
import { SearchView } from './components/SearchView';
import { AccountsView } from './components/AccountsView';
import { VideoPlayerOverlay } from './components/VideoPlayerOverlay';
import { ExitDialog } from './components/ExitDialog';

const EMPTY_CATALOG: CatalogBundle = {
  liveCategories: [],
  liveChannels: [],
  vodCategories: [],
  vodMovies: [],
  seriesCategories: [],
  seriesList: [],
  sourceMode: 'demo',
};

export const App: React.FC = () => {
  const [accounts, setAccounts] = useState<IptvAccount[]>(() => loadAccounts());
  const [activeAccountId, setActiveAccountId] = useState<string>(() =>
    loadActiveAccountId(loadAccounts())
  );
  const [section, setSection] = useState<NavSection>('home');
  const [catalog, setCatalog] = useState<CatalogBundle>(EMPTY_CATALOG);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  const [playerSettings, setPlayerSettings] = useState<PlayerSettings>(() => loadPlayerSettings());
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>(() => loadSubtitleStyle());

  const [continueWatching, setContinueWatching] = useState<WatchProgress[]>([]);
  const [progressMap, setProgressMap] = useState<Record<string, WatchProgress>>({});
  const [watchHistory, setWatchHistory] = useState<WatchProgress[]>([]);
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);

  const [detailMovie, setDetailMovie] = useState<VodMovie | null>(null);
  const [detailSeries, setDetailSeries] = useState<SeriesItem | null>(null);
  const [activePlayerItem, setActivePlayerItem] = useState<PlayableItem | null>(null);
  const [activeLiveList, setActiveLiveList] = useState<LiveChannel[]>([]);

  const [remoteSearch, setRemoteSearch] = useState<{ q: string; kind: SearchKind } | null>(null);
  const remoteSeriesRef = useRef<SeriesDetail | null>(null);

  const [exitDialogOpen, setExitDialogOpen] = useState(false);
  const lastShellFocusRef = useRef<HTMLElement | null>(null);

  // Return focus to where the user was once the player, detail or exit dialog closes
  const overlayOpen = Boolean(activePlayerItem || detailMovie || detailSeries || exitDialogOpen);
  useEffect(() => {
    if (!overlayOpen && lastShellFocusRef.current?.isConnected) {
      lastShellFocusRef.current.focus({ preventScroll: true });
    }
  }, [overlayOpen]);

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) || accounts[0],
    [accounts, activeAccountId]
  );

  const favoriteKeys = useMemo(() => new Set(favorites.map((f) => f.key)), [favorites]);

  // Sync user lists when account changes
  useEffect(() => {
    if (!activeAccount) return;
    setContinueWatching(loadContinueWatching(activeAccount.id));
    setProgressMap(loadAllProgressMap(activeAccount.id));
    setWatchHistory(loadWatchHistory(activeAccount.id));
    setFavorites(loadFavorites(activeAccount.id));
  }, [activeAccount]);

  // Load IPTV catalog (Xtream API / M3U / Demo)
  useEffect(() => {
    if (!activeAccount) return;
    let cancelled = false;
    setLoadingCatalog(true);
    setCatalogError('');

    loadCatalogForAccount(activeAccount, playerSettings.useDevProxy)
      .then((bundle) => {
        if (!cancelled) {
          setCatalog(bundle);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setCatalog(EMPTY_CATALOG);
          setCatalogError(
            err instanceof Error ? err.message : 'IPTV sunucusuna bağlanırken hata oluştu.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingCatalog(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeAccount, playerSettings.useDevProxy, reloadTick]);

  const handleBack = useCallback(() => {
    if (activePlayerItem) {
      setActivePlayerItem(null);
      return;
    }
    if (detailMovie || detailSeries) {
      setDetailMovie(null);
      setDetailSeries(null);
      return;
    }
    if (exitDialogOpen) {
      setExitDialogOpen(false);
      return;
    }
    if (section !== 'home') {
      setSection('home');
    } else if (isTizenRuntime()) {
      setExitDialogOpen(true);
    }
  }, [activePlayerItem, detailMovie, detailSeries, exitDialogOpen, section]);

  useGlobalSpatialNavigation(handleBack, Boolean(activePlayerItem));

  // Favorites are saved without M3U episodes, so take the current entry from the catalog
  const openSeries = useCallback(
    (series: SeriesItem) => {
      const current = catalog.seriesList.find(
        (s) => s.name === series.name && s.categoryId === series.categoryId
      );
      setDetailSeries(current?.m3uEpisodes ? current : series);
    },
    [catalog.seriesList]
  );

  const startPlaying = useCallback(
    (item: PlayableItem) => {
      setDetailMovie(null);
      setDetailSeries(null);
      setActivePlayerItem(item);
      if (activeAccount) {
        setWatchHistory(pushWatchHistory(activeAccount.id, item));
      }
    },
    [activeAccount]
  );

  // Saved entries do not contain the next episode: start right away and look it up meanwhile
  const playSaved = useCallback(
    (item: PlayableItem) => {
      startPlaying(item);
      if (!activeAccount || item.kind !== 'series' || !item.seriesId) return;
      const series = catalog.seriesList.find((s) => s.id === item.seriesId) || {
        id: item.seriesId,
        name: item.title,
        cover: item.poster || '',
        categoryId: '',
      };
      fetchSeriesDetail(activeAccount, series, playerSettings.useDevProxy)
        .then((detail) => {
          const episode = detail.seasons
            .flatMap((season) => detail.episodes[season] || [])
            .find((ep) => episodeKey(detail.info.id, ep) === item.key);
          if (!episode) return;
          const { nextEpisode } = buildEpisodePlayable(activeAccount, detail, episode, progressMap);
          setActivePlayerItem((current) =>
            current?.key === item.key ? { ...current, nextEpisode } : current
          );
        })
        .catch(() => {
          // Playback works without the next-episode card
        });
    },
    [activeAccount, catalog.seriesList, playerSettings.useDevProxy, progressMap, startPlaying]
  );

  const handlePlayLive = useCallback(
    (channel: LiveChannel, list?: LiveChannel[]) => {
      if (!activeAccount) return;
      const urls = buildLiveStreamUrls(
        activeAccount,
        channel,
        playerSettings.liveFormat,
        isTizenRuntime()
      );
      setActiveLiveList(list && list.length > 0 ? list : catalog.liveChannels);
      startPlaying({
        key: `live:${channel.id}`,
        id: channel.id,
        kind: 'live',
        title: channel.name,
        subtitle: `Kanal #${channel.num}${channel.categoryName ? ` • ${channel.categoryName}` : ''}`,
        poster: channel.streamIcon,
        backdrop: channel.streamIcon,
        url: urls.primary,
        fallbackUrl: urls.fallback,
        categoryId: channel.categoryId,
      });
    },
    [activeAccount, playerSettings.liveFormat, catalog.liveChannels, startPlaying]
  );

  const searchFromPhone = (q: string, kind: SearchKind) => {
    const found = searchCatalog(catalog, q, kind);
    const items: RemoteResult[] = [
      ...found.movies.map((m) => ({
        id: m.id,
        kind: 'movie' as const,
        name: m.name,
        sub: [m.year, m.categoryName].filter(Boolean).join(' • '),
        poster: m.streamIcon || '',
      })),
      ...found.series.map((s) => ({
        id: s.id,
        kind: 'series' as const,
        name: s.name,
        sub: [s.releaseDate?.slice(0, 4), s.categoryName].filter(Boolean).join(' • '),
        poster: s.cover || '',
      })),
      ...found.live.map((c) => ({
        id: c.id,
        kind: 'live' as const,
        name: c.name,
        sub: c.categoryName || '',
        poster: c.streamIcon || '',
      })),
    ];
    remoteClient.send({ t: 'results', q, kind, items });
    // A running film is not interrupted by searching for the next one
    if (activePlayerItem || q.trim().length < 2) return;
    setDetailMovie(null);
    setDetailSeries(null);
    setExitDialogOpen(false);
    setRemoteSearch({ q, kind });
    setSection('search');
  };

  const openSeriesFromPhone = (series: SeriesItem) => {
    if (!activeAccount) return;
    if (!activePlayerItem) {
      setDetailMovie(null);
      setDetailSeries(series);
    }
    fetchSeriesDetail(activeAccount, series, playerSettings.useDevProxy)
      .then((detail) => {
        remoteSeriesRef.current = detail;
        remoteClient.send({
          t: 'episodes',
          seriesId: series.id,
          name: series.name,
          seasons: detail.seasons.map((n) => ({
            n,
            episodes: (detail.episodes[n] || []).map((ep) => {
              const key = episodeKey(detail.info.id, ep);
              const progress = progressMap[key];
              const watched = progress?.completed
                ? 1
                : progress?.duration
                  ? progress.position / progress.duration
                  : 0;
              return { key, n: ep.episodeNum, title: ep.title, watched };
            }),
          })),
        });
      })
      .catch(() => {
        remoteClient.send({
          t: 'episodes',
          seriesId: series.id,
          name: series.name,
          seasons: [],
          error: 'Bölümler sunucudan alınamadı.',
        });
      });
  };

  const handlePhoneCommand = (command: AppCommand) => {
    if (!activeAccount) return;
    if (command.t === 'search') {
      searchFromPhone(String(command.q), command.kind);
    } else if (command.t === 'stop') {
      setActivePlayerItem(null);
    } else if (command.t === 'episode') {
      const detail = remoteSeriesRef.current;
      const episode = detail?.seasons
        .flatMap((season) => detail.episodes[season] || [])
        .find((ep) => episodeKey(detail.info.id, ep) === command.key);
      if (detail && episode) {
        startPlaying(buildEpisodePlayable(activeAccount, detail, episode, progressMap));
      }
    } else if (command.kind === 'live') {
      const channel = catalog.liveChannels.find((c) => c.id === command.id);
      if (channel) handlePlayLive(channel);
    } else if (command.kind === 'movie') {
      const movie = catalog.vodMovies.find((m) => m.id === command.id);
      if (movie) {
        startPlaying(buildMoviePlayable(activeAccount, movie, progressMap[`movie:${movie.id}`]));
      }
    } else {
      const series = catalog.seriesList.find((s) => s.id === command.id);
      if (series) openSeriesFromPhone(series);
    }
  };
  // Always the latest closure, so commands see the current catalog and player
  useEffect(() => {
    remoteClient.onCommand = handlePhoneCommand;
  });
  useEffect(() => remoteClient.start(), []);
  useEffect(() => {
    remoteClient.setReady(!loadingCatalog && !catalogError);
  }, [loadingCatalog, catalogError]);

  const handleProgressSave = useCallback(
    (item: PlayableItem, position: number, duration: number) => {
      if (!activeAccount) return;
      const updated = saveWatchProgress(activeAccount.id, item, position, duration);
      setContinueWatching(updated);
      setProgressMap(loadAllProgressMap(activeAccount.id));
    },
    [activeAccount]
  );

  const handleToggleFavoriteItem = useCallback(
    (fav: FavoriteItem) => {
      if (!activeAccount) return;
      setFavorites(toggleFavorite(activeAccount.id, fav));
    },
    [activeAccount]
  );

  const handleSelectAccount = (id: string) => {
    setActiveAccountId(id);
    saveActiveAccountId(id);
    setSection('home');
  };

  const handleAddAccount = (newAcc: IptvAccount) => {
    const next = [...accounts, newAcc];
    setAccounts(next);
    saveAccounts(next);
    setActiveAccountId(newAcc.id);
    saveActiveAccountId(newAcc.id);
    setSection('home');
  };

  const handleDeleteAccount = (id: string) => {
    const next = accounts.filter((a) => a.id !== id);
    setAccounts(next);
    saveAccounts(next);
    if (activeAccountId === id && next.length > 0) {
      setActiveAccountId(next[0].id);
      saveActiveAccountId(next[0].id);
    }
  };

  const handleUpdatePlayerSettings = (next: PlayerSettings) => {
    setPlayerSettings(next);
    savePlayerSettings(next);
  };

  const handleUpdateSubtitleStyle = (next: SubtitleStyle) => {
    setSubtitleStyle(next);
    saveSubtitleStyle(next);
  };

  const modalFavoriteActive = detailMovie
    ? favoriteKeys.has(`movie:${detailMovie.id}`)
    : detailSeries
      ? favoriteKeys.has(`series:${detailSeries.id}`)
      : false;

  const handleModalToggleFavorite = () => {
    if (detailMovie) {
      handleToggleFavoriteItem({
        key: `movie:${detailMovie.id}`,
        kind: 'movie',
        id: detailMovie.id,
        title: detailMovie.name,
        poster: detailMovie.streamIcon,
        backdrop: detailMovie.backdrop,
        rating: detailMovie.rating,
        year: detailMovie.year,
        categoryId: detailMovie.categoryId,
        addedAt: Date.now(),
        movie: detailMovie,
      });
    } else if (detailSeries) {
      handleToggleFavoriteItem({
        key: `series:${detailSeries.id}`,
        kind: 'series',
        id: detailSeries.id,
        title: detailSeries.name,
        poster: detailSeries.cover,
        backdrop: detailSeries.backdrop,
        rating: detailSeries.rating,
        year: detailSeries.releaseDate?.slice(0, 4),
        categoryId: detailSeries.categoryId,
        addedAt: Date.now(),
        series: { ...detailSeries, m3uEpisodes: undefined },
      });
    }
  };

  return (
    <>
      {/* Stays mounted during playback so category, search and scroll position are kept */}
      <div
        className="app-shell"
        style={{ visibility: activePlayerItem ? 'hidden' : undefined }}
        onFocus={(e) => {
          lastShellFocusRef.current = e.target;
        }}
      >
        <Sidebar
          active={section}
          accountName={activeAccount?.name || 'NovaTV'}
          onSelect={(next) => {
            setRemoteSearch(null);
            setSection(next);
          }}
        />

        <main className="main-content">
          {activeAccount?.type === 'demo' && section === 'home' && (
            <div className="top-banner-notice">
              <span>
                <strong>Demo Modu Aktif:</strong> Çoklu ses/altyazı ve Netflix arayüzünü hemen
                test edebilirsin. Kendi IPTV hesabına geçmek için sağdaki butona tıkla.
              </span>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-accent btn-sm"
                onClick={() => setSection('accounts')}
              >
                Kendi IPTV Hesabımı Bağla
              </button>
            </div>
          )}

          {!loadingCatalog && !catalogError && Boolean(catalog.failedLists?.length) && (
            <div className="top-banner-notice">
              <span>
                <strong>Eksik yüklendi:</strong> {catalog.failedLists!.join(', ')} sunucudan tam
                alınamadı.
              </span>
              <button
                type="button"
                data-focusable="true"
                className="btn btn-accent btn-sm"
                onClick={() => setReloadTick((t) => t + 1)}
              >
                <RefreshCw size={16} /> Tekrar Dene
              </button>
            </div>
          )}

          {loadingCatalog && section !== 'accounts' ? (
            <div
              style={{
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 18,
              }}
            >
              <div className="spinner" />
              <div style={{ fontSize: 18, fontWeight: 700 }}>
                {activeAccount?.name} yükleniyor...
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                Canlı TV, Filmler ve Diziler senkronize ediliyor
              </div>
            </div>
          ) : catalogError && section !== 'accounts' ? (
            <div
              style={{
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 16,
                padding: 40,
                textAlign: 'center',
              }}
            >
              <AlertCircle size={48} color="#ff5c6c" />
              <h2 style={{ margin: 0 }}>IPTV Sunucusuna Bağlanılamadı</h2>
              <p style={{ maxWidth: 580, color: 'var(--text-secondary)', margin: 0 }}>
                {catalogError}
              </p>
              <div style={{ display: 'flex', gap: 12, marginTop: 8 }}>
                <button
                  type="button"
                  data-focusable="true"
                  className="btn btn-accent"
                  onClick={() => setReloadTick((t) => t + 1)}
                >
                  <RefreshCw size={18} /> Tekrar Dene
                </button>
                <button
                  type="button"
                  data-focusable="true"
                  className="btn btn-ghost"
                  onClick={() => setSection('accounts')}
                >
                  Hesap Ayarlarına Git
                </button>
              </div>
            </div>
          ) : (
            <>
              {section === 'home' && (
                <HomeView
                  catalog={catalog}
                  continueWatching={continueWatching}
                  watchHistory={watchHistory}
                  favorites={favorites}
                  onPlayItem={playSaved}
                  onPlayLive={(ch) => handlePlayLive(ch)}
                  onOpenMovie={setDetailMovie}
                  onOpenSeries={openSeries}
                  onNavigate={setSection}
                />
              )}

              {section === 'live' && activeAccount && (
                <LiveTvView
                  account={activeAccount}
                  useDevProxy={playerSettings.useDevProxy}
                  categories={catalog.liveCategories}
                  channels={catalog.liveChannels}
                  favoriteKeys={favoriteKeys}
                  onPlayChannel={handlePlayLive}
                  onToggleFavorite={(ch) =>
                    handleToggleFavoriteItem({
                      key: `live:${ch.id}`,
                      kind: 'live',
                      id: ch.id,
                      title: ch.name,
                      poster: ch.streamIcon,
                      categoryId: ch.categoryId,
                      addedAt: Date.now(),
                      live: ch,
                    })
                  }
                />
              )}

              {section === 'movies' && (
                <MediaGridView
                  mode="movies"
                  categories={catalog.vodCategories}
                  movies={catalog.vodMovies}
                  onSelectMovie={setDetailMovie}
                />
              )}

              {section === 'series' && (
                <MediaGridView
                  mode="series"
                  categories={catalog.seriesCategories}
                  series={catalog.seriesList}
                  onSelectSeries={openSeries}
                />
              )}

              {section === 'favorites' && (
                <FavoritesView
                  continueWatching={continueWatching}
                  favorites={favorites}
                  watchHistory={watchHistory}
                  onPlayItem={playSaved}
                  onPlayLive={(ch) => handlePlayLive(ch)}
                  onOpenMovie={setDetailMovie}
                  onOpenSeries={openSeries}
                  onRemoveContinue={(key) => {
                    if (!activeAccount) return;
                    setContinueWatching(removeContinueWatching(activeAccount.id, key));
                    setProgressMap(loadAllProgressMap(activeAccount.id));
                  }}
                />
              )}

              {section === 'search' && (
                <SearchView
                  catalog={catalog}
                  remoteSearch={remoteSearch}
                  onPlayLive={(ch) => handlePlayLive(ch)}
                  onOpenMovie={setDetailMovie}
                  onOpenSeries={openSeries}
                />
              )}

              {section === 'accounts' && (
                <AccountsView
                  accounts={accounts}
                  activeAccountId={activeAccountId}
                  authInfo={catalog.authInfo}
                  sourceMode={catalog.sourceMode}
                  playerSettings={playerSettings}
                  subtitleStyle={subtitleStyle}
                  onSelectAccount={handleSelectAccount}
                  onAddAccount={handleAddAccount}
                  onDeleteAccount={handleDeleteAccount}
                  onRefreshCatalog={() => setReloadTick((t) => t + 1)}
                  onUpdatePlayerSettings={handleUpdatePlayerSettings}
                  onUpdateSubtitleStyle={handleUpdateSubtitleStyle}
                />
              )}
            </>
          )}
        </main>
      </div>

      {exitDialogOpen && <ExitDialog onCancel={() => setExitDialogOpen(false)} />}

      {/* Detail Modal */}
      {(detailMovie || detailSeries) && !activePlayerItem && activeAccount && (
        <DetailModal
          account={activeAccount}
          useDevProxy={playerSettings.useDevProxy}
          movie={detailMovie}
          series={detailSeries}
          progressMap={progressMap}
          isFavorite={modalFavoriteActive}
          onToggleFavorite={handleModalToggleFavorite}
          onPlay={startPlaying}
          onClose={() => {
            setDetailMovie(null);
            setDetailSeries(null);
          }}
        />
      )}

      {/* Fullscreen Video Player */}
      {activePlayerItem && (
        <VideoPlayerOverlay
          item={activePlayerItem}
          liveChannels={activeLiveList}
          playerSettings={playerSettings}
          subtitleStyle={subtitleStyle}
          onUpdateSubtitleStyle={handleUpdateSubtitleStyle}
          onProgressSave={handleProgressSave}
          onSwitchLiveChannel={(ch) => handlePlayLive(ch, activeLiveList)}
          onPlayNextEpisode={(next) => startPlaying(next)}
          onClose={() => setActivePlayerItem(null)}
        />
      )}
    </>
  );
};

export default App;
