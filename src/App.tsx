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
import {
  buildLiveStreamUrls,
  buildSeriesEpisodeStreamUrl,
  buildVodStreamUrl,
  fetchSeriesDetail,
  loadCatalogForAccount,
} from './services/xtreamApi';
import { isTizenRuntime, parseIptvInput } from './services/urlParser';
import {
  clearLastMainFocus,
  focusMainContent,
  getLastMainFocus,
  isVisibleFocusable,
  useGlobalSpatialNavigation,
} from './hooks/useRemoteControl';
import { remoteClient } from './remote/remoteClient';
import type { RemoteResult } from './remote/protocol';
import { Sidebar } from './components/Sidebar';
import { HomeView } from './components/HomeView';
import { LiveTvView } from './components/LiveTvView';
import { MediaGridView } from './components/MediaGridView';
import { DetailModal } from './components/DetailModal';
import { ActorModal } from './components/ActorModal';
import { FavoritesView } from './components/FavoritesView';
import { SearchView } from './components/SearchView';
import { AccountsView } from './components/AccountsView';
import { VideoPlayerOverlay } from './components/VideoPlayerOverlay';
import { ExitDialog } from './components/ExitDialog';
import { clearFailedImageCache } from './components/SmartImage';

const EMPTY_CATALOG: CatalogBundle = {
  liveCategories: [],
  liveChannels: [],
  vodCategories: [],
  vodMovies: [],
  seriesCategories: [],
  seriesList: [],
  sourceMode: 'demo',
};

const TvLiveClock: React.FC = () => {
  const [timeStr, setTimeStr] = useState(() =>
    new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
  );
  useEffect(() => {
    const id = setInterval(() => {
      setTimeStr(new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }));
    }, 15000);
    return () => clearInterval(id);
  }, []);
  return <div className="tv-clock">{timeStr}</div>;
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
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const [playerSettings, setPlayerSettings] = useState<PlayerSettings>(() => loadPlayerSettings());
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>(() => loadSubtitleStyle());

  const [continueWatching, setContinueWatching] = useState<WatchProgress[]>([]);
  const [progressMap, setProgressMap] = useState<Record<string, WatchProgress>>({});
  const [watchHistory, setWatchHistory] = useState<WatchProgress[]>([]);
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);

  const [detailMovie, setDetailMovie] = useState<VodMovie | null>(null);
  const [detailSeries, setDetailSeries] = useState<SeriesItem | null>(null);
  const [selectedActor, setSelectedActor] = useState<string | null>(null);
  const [activePlayerItem, setActivePlayerItem] = useState<PlayableItem | null>(null);
  const [activeLiveList, setActiveLiveList] = useState<LiveChannel[]>([]);
  const [exitOpen, setExitOpen] = useState(false);
  const [remoteSearchQuery, setRemoteSearchQuery] = useState('');
  const focusBeforePlayerRef = useRef<HTMLElement | null>(null);

  const handleSelectSection = useCallback((next: NavSection) => {
    clearLastMainFocus();
    setSection(next);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        focusMainContent();
      });
    });
  }, []);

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
          setLastSyncedAt(Date.now());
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

  // Auto-refresh catalog when returning to TV app after >30 min in background
  useEffect(() => {
    const onVisibility = () => {
      if (!document.hidden && lastSyncedAt && Date.now() - lastSyncedAt > 30 * 60 * 1000) {
        clearFailedImageCache();
        setReloadTick((t) => t + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [lastSyncedAt]);

  const handleManualRefresh = useCallback(() => {
    clearFailedImageCache();
    setReloadTick((t) => t + 1);
  }, []);

  const closePlayer = useCallback(() => {
    setActivePlayerItem(null);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const target = isVisibleFocusable(focusBeforePlayerRef.current)
          ? focusBeforePlayerRef.current
          : isVisibleFocusable(getLastMainFocus())
            ? getLastMainFocus()
            : null;
        if (target) {
          target.focus({ preventScroll: true });
        } else {
          focusMainContent();
        }
      });
    });
  }, []);

  const handleBack = useCallback(() => {
    if (exitOpen) {
      setExitOpen(false);
      return;
    }
    if (activePlayerItem) {
      closePlayer();
      return;
    }
    if (selectedActor) {
      setSelectedActor(null);
      return;
    }
    if (detailMovie || detailSeries) {
      setDetailMovie(null);
      setDetailSeries(null);
      return;
    }
    if (section !== 'home') {
      handleSelectSection('home');
    } else if (isTizenRuntime()) {
      setExitOpen(true);
    }
  }, [exitOpen, activePlayerItem, closePlayer, selectedActor, detailMovie, detailSeries, section, handleSelectSection]);

  useGlobalSpatialNavigation(handleBack, Boolean(activePlayerItem));

  const startPlaying = useCallback(
    (item: PlayableItem) => {
      const cur = document.activeElement as HTMLElement | null;
      if (cur && cur.closest('.main-content') && !cur.closest('[data-focus-scope]')) {
        focusBeforePlayerRef.current = cur;
      } else {
        focusBeforePlayerRef.current = getLastMainFocus();
      }
      setSelectedActor(null);
      setDetailMovie(null);
      setDetailSeries(null);
      setActivePlayerItem(item);
      if (activeAccount) {
        setWatchHistory(pushWatchHistory(activeAccount.id, item));
      }
    },
    [activeAccount]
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

  const handleAddAccount = useCallback(
    (newAcc: IptvAccount) => {
      setAccounts((prev) => {
        const next = [...prev, newAcc];
        saveAccounts(next);
        return next;
      });
      setActiveAccountId(newAcc.id);
      saveActiveAccountId(newAcc.id);
      setSection('home');
    },
    []
  );

  // Start Android phone remote client on mount & sync catalog readiness
  useEffect(() => {
    remoteClient.start();
  }, []);

  useEffect(() => {
    remoteClient.setReady(!loadingCatalog && !catalogError);
  }, [loadingCatalog, catalogError]);

  // Handle commands sent from the paired Android phone remote (search, open, episode, M3U, text)
  useEffect(() => {
    remoteClient.onCommand = (cmd) => {
      if (cmd.t === 'stop') {
        setActivePlayerItem(null);
        return;
      }

      if (cmd.t === 'typeText') {
        const active = document.activeElement;
        if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
          const proto =
            active instanceof HTMLTextAreaElement
              ? window.HTMLTextAreaElement.prototype
              : window.HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(active, cmd.text);
          else active.value = cmd.text;
          active.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          setRemoteSearchQuery(cmd.text);
          setSection('search');
        }
        return;
      }

      if (cmd.t === 'addAccount') {
        const url = cmd.m3uUrl.trim();
        if (!url) {
          remoteClient.send({
            t: 'accountResult',
            ok: false,
            message: 'M3U linki boş olamaz.',
          });
          return;
        }
        const parsed = parseIptvInput(url, cmd.name || 'Telefondan Eklenen IPTV');
        const newAcc: IptvAccount = {
          ...parsed,
          id: `acc-${Date.now()}`,
          createdAt: Date.now(),
        };
        handleAddAccount(newAcc);
        remoteClient.send({
          t: 'accountResult',
          ok: true,
          message: `"${newAcc.name}" TV'ye eklendi ve bağlanılıyor!`,
        });
        return;
      }

      if (cmd.t === 'search') {
        const q = cmd.q.trim().toLocaleLowerCase('tr-TR');
        const items: RemoteResult[] = [];
        if (q.length >= 2) {
          if (cmd.kind === 'all' || cmd.kind === 'movie') {
            for (const m of catalog.vodMovies) {
              if (m.name.toLocaleLowerCase('tr-TR').includes(q)) {
                items.push({
                  id: m.id,
                  kind: 'movie',
                  name: m.name,
                  sub: m.year || m.categoryName || 'Film',
                  poster: m.streamIcon,
                });
                if (items.length >= 40) break;
              }
            }
          }
          if (cmd.kind === 'all' || cmd.kind === 'series') {
            for (const s of catalog.seriesList) {
              if (s.name.toLocaleLowerCase('tr-TR').includes(q)) {
                items.push({
                  id: s.id,
                  kind: 'series',
                  name: s.name,
                  sub: s.year || s.categoryName || 'Dizi',
                  poster: s.cover,
                });
                if (items.length >= 70) break;
              }
            }
          }
          if (cmd.kind === 'all' || cmd.kind === 'live') {
            for (const c of catalog.liveChannels) {
              if (c.name.toLocaleLowerCase('tr-TR').includes(q)) {
                items.push({
                  id: c.id,
                  kind: 'live',
                  name: c.name,
                  sub: c.categoryName || 'Canlı TV',
                  poster: c.streamIcon,
                });
                if (items.length >= 100) break;
              }
            }
          }
        }
        remoteClient.send({ t: 'results', q: cmd.q, kind: cmd.kind, items });
        return;
      }

      if (cmd.t === 'open' && activeAccount) {
        if (cmd.kind === 'live') {
          const ch = catalog.liveChannels.find((c) => c.id === cmd.id);
          if (ch) handlePlayLive(ch);
        } else if (cmd.kind === 'movie') {
          const m = catalog.vodMovies.find((x) => x.id === cmd.id);
          if (m) {
            const prog = progressMap[`movie:${m.id}`];
            startPlaying({
              key: `movie:${m.id}`,
              id: m.id,
              kind: 'movie',
              title: m.name,
              subtitle: [m.year, m.genre].filter(Boolean).join(' • '),
              poster: m.streamIcon,
              backdrop: m.backdrop || m.streamIcon,
              url: buildVodStreamUrl(activeAccount, m),
              resumePosition: prog && !prog.completed ? prog.position : 0,
            });
          }
        } else if (cmd.kind === 'series') {
          const s = catalog.seriesList.find((x) => x.id === cmd.id);
          if (s) {
            void fetchSeriesDetail(activeAccount, s, playerSettings.useDevProxy)
              .then((detail) => {
                const seasons = detail.seasons.map((n) => ({
                  n,
                  episodes: (detail.episodes[n] || []).map((ep) => {
                    const key = `series:${detail.info.id}:s${ep.seasonNum}e${ep.episodeNum}`;
                    const p = progressMap[key];
                    const watched = p?.completed
                      ? 1
                      : p && p.duration > 0
                        ? p.position / p.duration
                        : 0;
                    return { key, n: ep.episodeNum, title: ep.title, watched };
                  }),
                }));
                remoteClient.send({
                  t: 'episodes',
                  seriesId: s.id,
                  name: detail.info.name,
                  seasons,
                });
              })
              .catch(() => {
                remoteClient.send({
                  t: 'episodes',
                  seriesId: s.id,
                  name: s.name,
                  seasons: [],
                  error: 'Bölümler yüklenemedi.',
                });
              });
          }
        }
        return;
      }

      if (cmd.t === 'episode' && activeAccount) {
        const s = catalog.seriesList.find((x) => x.id === cmd.seriesId);
        if (!s) return;
        void fetchSeriesDetail(activeAccount, s, playerSettings.useDevProxy).then((detail) => {
          for (const sNum of detail.seasons) {
            const eps = detail.episodes[sNum] || [];
            const idx = eps.findIndex(
              (ep) => `series:${detail.info.id}:s${ep.seasonNum}e${ep.episodeNum}` === cmd.key
            );
            if (idx >= 0) {
              const ep = eps[idx];
              const nextEp = eps[idx + 1];
              const prog = progressMap[cmd.key];
              startPlaying({
                key: cmd.key,
                id: ep.id,
                kind: 'series',
                title: detail.info.name,
                subtitle: `S${ep.seasonNum} B${ep.episodeNum} • ${ep.title}`,
                poster: detail.info.cover,
                backdrop: ep.cover || detail.info.backdrop,
                url: buildSeriesEpisodeStreamUrl(activeAccount, ep),
                seriesId: detail.info.id,
                seasonNum: ep.seasonNum,
                episodeNum: ep.episodeNum,
                resumePosition: prog && !prog.completed ? prog.position : 0,
                duration: ep.durationSecs,
                nextEpisode: nextEp
                  ? {
                      key: `series:${detail.info.id}:s${nextEp.seasonNum}e${nextEp.episodeNum}`,
                      id: nextEp.id,
                      kind: 'series',
                      title: detail.info.name,
                      subtitle: `S${nextEp.seasonNum} B${nextEp.episodeNum} • ${nextEp.title}`,
                      poster: detail.info.cover,
                      backdrop: nextEp.cover || detail.info.backdrop,
                      url: buildSeriesEpisodeStreamUrl(activeAccount, nextEp),
                      seriesId: detail.info.id,
                      seasonNum: nextEp.seasonNum,
                      episodeNum: nextEp.episodeNum,
                      duration: nextEp.durationSecs,
                    }
                  : undefined,
              });
              break;
            }
          }
        });
      }
    };
    return () => {
      remoteClient.onCommand = null;
    };
  }, [
    activeAccount,
    catalog,
    progressMap,
    playerSettings.useDevProxy,
    handleAddAccount,
    handlePlayLive,
    startPlaying,
  ]);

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

  const similarMovies = useMemo(() => {
    if (!detailMovie) return [];
    const sameCat = catalog.vodMovies.filter(
      (m) => m.id !== detailMovie.id && m.categoryId === detailMovie.categoryId
    );
    const pool = sameCat.length >= 4 ? sameCat : catalog.vodMovies.filter((m) => m.id !== detailMovie.id);
    return pool.slice(0, 10);
  }, [detailMovie, catalog.vodMovies]);

  const similarSeries = useMemo(() => {
    if (!detailSeries) return [];
    const sameCat = catalog.seriesList.filter(
      (s) => s.id !== detailSeries.id && s.categoryId === detailSeries.categoryId
    );
    const pool = sameCat.length >= 4 ? sameCat : catalog.seriesList.filter((s) => s.id !== detailSeries.id);
    return pool.slice(0, 10);
  }, [detailSeries, catalog.seriesList]);

  const playerFavKey = activePlayerItem
    ? activePlayerItem.kind === 'series' && activePlayerItem.seriesId
      ? `series:${activePlayerItem.seriesId}`
      : activePlayerItem.key
    : '';
  const playerFavoriteActive = Boolean(playerFavKey && favoriteKeys.has(playerFavKey));

  const handlePlayerToggleFavorite = useCallback(() => {
    if (!activePlayerItem) return;
    if (activePlayerItem.kind === 'live') {
      const ch = catalog.liveChannels.find((c) => c.id === activePlayerItem.id);
      if (ch) {
        handleToggleFavoriteItem({
          key: `live:${ch.id}`,
          kind: 'live',
          id: ch.id,
          title: ch.name,
          poster: ch.streamIcon,
          categoryId: ch.categoryId,
          addedAt: Date.now(),
          live: ch,
        });
      }
    } else if (activePlayerItem.kind === 'movie') {
      const m = catalog.vodMovies.find((x) => x.id === activePlayerItem.id);
      if (m) {
        handleToggleFavoriteItem({
          key: `movie:${m.id}`,
          kind: 'movie',
          id: m.id,
          title: m.name,
          poster: m.streamIcon,
          backdrop: m.backdrop,
          rating: m.rating,
          year: m.year,
          categoryId: m.categoryId,
          addedAt: Date.now(),
          movie: m,
        });
      }
    } else if (activePlayerItem.kind === 'series' && activePlayerItem.seriesId) {
      const s = catalog.seriesList.find((x) => x.id === activePlayerItem.seriesId);
      if (s) {
        handleToggleFavoriteItem({
          key: `series:${s.id}`,
          kind: 'series',
          id: s.id,
          title: s.name,
          poster: s.cover,
          backdrop: s.backdrop,
          rating: s.rating,
          year: s.releaseDate?.slice(0, 4),
          categoryId: s.categoryId,
          addedAt: Date.now(),
          series: s,
        });
      }
    }
  }, [activePlayerItem, catalog, handleToggleFavoriteItem]);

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
        series: detailSeries,
      });
    }
  };

  return (
    <>
      <div className="app-shell" style={activePlayerItem ? { display: 'none' } : undefined}>
        <TvLiveClock />
        <Sidebar
          active={section}
          accountName={activeAccount?.name || 'NovaTV'}
          onSelect={handleSelectSection}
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
                {section === 'home' && activeAccount && (
                  <HomeView
                    account={activeAccount}
                    useDevProxy={playerSettings.useDevProxy}
                    catalog={catalog}
                    continueWatching={continueWatching}
                    watchHistory={watchHistory}
                    favorites={favorites}
                    progressMap={progressMap}
                    onPlayItem={startPlaying}
                    onPlayLive={(ch) => handlePlayLive(ch)}
                    onOpenMovie={setDetailMovie}
                    onOpenSeries={setDetailSeries}
                    onNavigate={handleSelectSection}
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

                {section === 'movies' && activeAccount && (
                  <MediaGridView
                    account={activeAccount}
                    useDevProxy={playerSettings.useDevProxy}
                    mode="movies"
                    categories={catalog.vodCategories}
                    movies={catalog.vodMovies}
                    progressMap={progressMap}
                    onSelectMovie={setDetailMovie}
                  />
                )}

                {section === 'series' && activeAccount && (
                  <MediaGridView
                    account={activeAccount}
                    useDevProxy={playerSettings.useDevProxy}
                    mode="series"
                    categories={catalog.seriesCategories}
                    series={catalog.seriesList}
                    progressMap={progressMap}
                    onSelectSeries={setDetailSeries}
                  />
                )}

                {section === 'favorites' && (
                  <FavoritesView
                    continueWatching={continueWatching}
                    favorites={favorites}
                    watchHistory={watchHistory}
                    onPlayItem={startPlaying}
                    onPlayLive={(ch) => handlePlayLive(ch)}
                    onOpenMovie={setDetailMovie}
                    onOpenSeries={setDetailSeries}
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
                    initialQuery={remoteSearchQuery}
                    onPlayLive={(ch) => handlePlayLive(ch)}
                    onOpenMovie={setDetailMovie}
                    onOpenSeries={setDetailSeries}
                  />
                )}

                {section === 'accounts' && (
                  <AccountsView
                    accounts={accounts}
                    activeAccountId={activeAccountId}
                    authInfo={catalog.authInfo}
                    sourceMode={catalog.sourceMode}
                    isRefreshing={loadingCatalog}
                    lastSyncedAt={lastSyncedAt}
                    catalogCounts={{
                      live: catalog.liveChannels.length,
                      movies: catalog.vodMovies.length,
                      series: catalog.seriesList.length,
                    }}
                    playerSettings={playerSettings}
                    subtitleStyle={subtitleStyle}
                    onSelectAccount={handleSelectAccount}
                    onAddAccount={handleAddAccount}
                    onDeleteAccount={handleDeleteAccount}
                    onRefreshCatalog={handleManualRefresh}
                    onUpdatePlayerSettings={handleUpdatePlayerSettings}
                    onUpdateSubtitleStyle={handleUpdateSubtitleStyle}
                  />
                )}
              </>
            )}
          </main>
        </div>

      {/* Detail Modal */}
      {(detailMovie || detailSeries) && !activePlayerItem && activeAccount && (
        <DetailModal
          account={activeAccount}
          useDevProxy={playerSettings.useDevProxy}
          movie={detailMovie}
          series={detailSeries}
          similarMovies={similarMovies}
          similarSeries={similarSeries}
          progressMap={progressMap}
          isFavorite={modalFavoriteActive}
          onToggleFavorite={handleModalToggleFavorite}
          onSelectActor={setSelectedActor}
          onSelectSimilarMovie={(m) => {
            setDetailSeries(null);
            setDetailMovie(m);
          }}
          onSelectSimilarSeries={(s) => {
            setDetailMovie(null);
            setDetailSeries(s);
          }}
          onPlay={startPlaying}
          onClose={() => {
            setSelectedActor(null);
            setDetailMovie(null);
            setDetailSeries(null);
          }}
        />
      )}

      {/* Actor Filmography Modal (shows all movies & series in user's IPTV catalog!) */}
      {selectedActor && !activePlayerItem && activeAccount && (
        <ActorModal
          actorName={selectedActor}
          account={activeAccount}
          useDevProxy={playerSettings.useDevProxy}
          catalog={catalog}
          onSelectMovie={(m) => {
            setSelectedActor(null);
            setDetailSeries(null);
            setDetailMovie(m);
          }}
          onSelectSeries={(s) => {
            setSelectedActor(null);
            setDetailMovie(null);
            setDetailSeries(s);
          }}
          onClose={() => setSelectedActor(null)}
        />
      )}

      {/* Tizen Home Exit Confirmation Dialog */}
      {exitOpen && !activePlayerItem && <ExitDialog onCancel={() => setExitOpen(false)} />}

      {/* Fullscreen Video Player */}
      {activePlayerItem && (
        <VideoPlayerOverlay
          account={activeAccount}
          item={activePlayerItem}
          liveChannels={activeLiveList}
          playerSettings={playerSettings}
          subtitleStyle={subtitleStyle}
          isFavorite={playerFavoriteActive}
          onToggleFavorite={handlePlayerToggleFavorite}
          onUpdateSubtitleStyle={handleUpdateSubtitleStyle}
          onProgressSave={handleProgressSave}
          onSwitchLiveChannel={(ch) => handlePlayLive(ch, activeLiveList)}
          onPlayNextEpisode={(next) => startPlaying(next)}
          onClose={closePlayer}
        />
      )}
    </>
  );
};

export default App;
