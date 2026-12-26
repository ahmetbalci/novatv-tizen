import { logTv } from '../services/tvDiagnostics';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  FastForward,
  Heart,
  List,
  Maximize2,
  Pause,
  Play,
  Rewind,
  SkipForward,
  Subtitles,
  Volume2,
  X,
} from 'lucide-react';
import type {
  EpgEntry,
  IptvAccount,
  LiveChannel,
  PlayableItem,
  PlayerSettings,
  SubtitleStyle,
} from '../types/iptv';
import { createPlayerEngine } from '../player/createPlayer';
import type {
  MediaTrack,
  PlaybackState,
  PlayerEngine,
  StreamStats,
} from '../player/types';
import { fetchShortEpg } from '../services/xtreamApi';
import { isTizenRuntime } from '../services/urlParser';
import { mapKeyEventToAction, moveSpatialFocus } from '../hooks/useRemoteControl';
import { remoteClient } from '../remote/remoteClient';
import { ChannelBadgeFallback, SmartImage } from './SmartImage';
import { CatalogFilterInput } from './TvKeyboard';

interface VideoPlayerOverlayProps {
  account?: IptvAccount;
  item: PlayableItem;
  liveChannels?: LiveChannel[];
  playerSettings: PlayerSettings;
  subtitleStyle: SubtitleStyle;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onUpdateSubtitleStyle: (next: SubtitleStyle) => void;
  onProgressSave: (item: PlayableItem, position: number, duration: number) => void;
  onSwitchLiveChannel?: (channel: LiveChannel) => void;
  onPlayNextEpisode?: (next: PlayableItem) => void;
  onClose: () => void;
}

type DrawerMode = 'none' | 'audio' | 'subtitle' | 'channels';

const LONG_PRESS_MS = 380;

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const VideoPlayerOverlay: React.FC<VideoPlayerOverlayProps> = ({
  account,
  item,
  liveChannels = [],
  playerSettings,
  subtitleStyle,
  isFavorite = false,
  onToggleFavorite,
  onUpdateSubtitleStyle,
  onProgressSave,
  onSwitchLiveChannel,
  onPlayNextEpisode,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const engineRef = useRef<PlayerEngine | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedSecRef = useRef<number>(0);
  const currentTimeRef = useRef<number>(0);
  const durationRef = useRef<number>(0);

  // OK / Enter long-press state (holds >= 380ms -> open Live Channel List)
  const enterHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enterLongPressedRef = useRef<boolean>(false);
  const enterDownActiveRef = useRef<boolean>(false);
  const mouseHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mouseLongPressedRef = useRef<boolean>(false);

  const activeChannelBtnRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const errorBoxRef = useRef<HTMLDivElement | null>(null);
  const seekBarRef = useRef<HTMLButtonElement | null>(null);
  const playPauseBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusBeforeDrawerRef = useRef<HTMLElement | null>(null);
  const scrubSecRef = useRef<number | null>(null);
  const scrubStreakRef = useRef<{ dir: -1 | 1; count: number; at: number }>({
    dir: 1,
    count: 0,
    at: 0,
  });

  const [playbackState, setPlaybackState] = useState<PlaybackState>('loading');
  const [bufferPercent, setBufferPercent] = useState(0);
  const [currentSec, setCurrentSec] = useState(item.resumePosition || 0);
  const [durationSec, setDurationSec] = useState(item.duration || 0);
  const [scrubSec, setScrubSec] = useState<number | null>(null);
  const [seekBarFocused, setSeekBarFocused] = useState(false);
  const [audioTracks, setAudioTracks] = useState<MediaTrack[]>([]);
  const [subtitleTracks, setSubtitleTracks] = useState<MediaTrack[]>([]);
  const [subtitleCue, setSubtitleCue] = useState('');
  const [stats, setStats] = useState<StreamStats | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [osdVisible, setOsdVisible] = useState(true);
  const [drawer, setDrawer] = useState<DrawerMode>('none');
  const [channelFilter, setChannelFilter] = useState('');
  const [channelLimit, setChannelLimit] = useState(250);
  const [aspectRatio, setAspectRatio] = useState<'contain' | 'cover' | 'stretch'>(
    playerSettings.aspectRatio
  );
  const [showNextBanner, setShowNextBanner] = useState(false);
  const [nextDismissed, setNextDismissed] = useState(false);
  const [nextCountdown, setNextCountdown] = useState(10);
  const [zappingVisible, setZappingVisible] = useState(false);
  const [zappingEpg, setZappingEpg] = useState<EpgEntry[]>([]);
  const [toastMsg, setToastMsg] = useState('');
  const zappingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zappedSwitchRef = useRef(false);
  const zapTimer = useRef<ReturnType<typeof setTimeout>>();
  const zapIndex = useRef<number | null>(null);
  const [zapPreview, setZapPreview] = useState<LiveChannel | null>(null);
  const cancelZap = useCallback(() => {
    clearTimeout(zapTimer.current);
    zapIndex.current = null;
    setZapPreview(null);
  }, []);

  const useAvPlay = isTizenRuntime() && Boolean(window.webapis?.avplay);

  const changeChannelFilter = useCallback((value: string) => {
    setChannelFilter(value);
    setChannelLimit(250);
  }, []);

  const filteredLiveChannels = useMemo(() => {
    const q = channelFilter.trim().toLowerCase();
    if (!q) return liveChannels;
    return liveChannels.filter(
      (c) => c.name.toLowerCase().includes(q) || String(c.num).includes(q)
    );
  }, [liveChannels, channelFilter]);

  const scheduleOsdHide = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      if (drawer === 'none' && scrubSecRef.current === null) {
        setOsdVisible(false);
      }
    }, 4500);
  }, [drawer]);

  const revealOsd = useCallback(() => {
    setOsdVisible(true);
    scheduleOsdHide();
  }, [scheduleOsdHide]);

  const openDrawer = useCallback(
    (next: DrawerMode) => {
      if (next !== 'none' && drawer === 'none') {
        const cur = document.activeElement as HTMLElement | null;
        if (cur && cur.getAttribute('data-focusable') === 'true') {
          prevFocusBeforeDrawerRef.current = cur;
        }
      }
      setOsdVisible(true);
      setDrawer(next);
    },
    [drawer]
  );

  const closeDrawer = useCallback(() => {
    setDrawer('none');
    revealOsd();
    const prev = prevFocusBeforeDrawerRef.current;
    requestAnimationFrame(() => {
      if (prev && prev.isConnected) {
        prev.focus({ preventScroll: true });
      } else {
        playPauseBtnRef.current?.focus({ preventScroll: true });
      }
    });
  }, [revealOsd]);

  const commitScrub = useCallback(() => {
    const target = scrubSecRef.current;
    if (target === null) return;
    scrubSecRef.current = null;
    setScrubSec(null);
    // Save only positions confirmed by the media engine.
    engineRef.current?.seekTo(target);
  }, []);

  const cancelScrub = useCallback(() => {
    scrubSecRef.current = null;
    setScrubSec(null);
  }, []);

  const stepScrub = useCallback(
    (dir: -1 | 1) => {
      if (item.kind === 'live') return;
      const dur = durationRef.current;
      const now = Date.now();
      const st = scrubStreakRef.current;
      if (st.dir === dir && now - st.at < 700) {
        st.count += 1;
      } else {
        st.dir = dir;
        st.count = 1;
      }
      st.at = now;

      // Smooth accelerating step: tap = 10s, holding/tapping rapidly ramps 10 -> 20 -> 30 -> 60 -> 120s
      // Does NOT touch playback yet — user confirms with OK (Enter) or cancels with Back!
      const step =
        st.count <= 2 ? 10 : st.count <= 5 ? 20 : st.count <= 9 ? 30 : st.count <= 14 ? 60 : 120;

      const base = scrubSecRef.current !== null ? scrubSecRef.current : currentTimeRef.current;
      const next = Math.max(0, Math.min(dur || Infinity, base + dir * step));
      scrubSecRef.current = next;
      setScrubSec(next);
      setOsdVisible(true);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    },
    [item.kind]
  );

  const openChannelDrawer = useCallback(() => {
    if (item.kind !== 'live' || liveChannels.length === 0) return;
    cancelZap();
    const currentIdx = liveChannels.findIndex((c) => c.id === item.id);
    if (currentIdx >= channelLimit - 20) {
      setChannelLimit(currentIdx + 120);
    }
    if (drawer === 'channels') {
      closeDrawer();
    } else {
      openDrawer('channels');
    }
  }, [item.kind, item.id, liveChannels, channelLimit, drawer, openDrawer, closeDrawer, cancelZap]);

  // Auto-focus inside EVERY opened drawer (Audio, Subtitle, Channels) so TV D-Pad works immediately!
  useEffect(() => {
    if (drawer === 'none') return;
    const t = setTimeout(() => {
      if (drawer === 'channels' && activeChannelBtnRef.current) {
        activeChannelBtnRef.current.scrollIntoView({ behavior: 'auto', block: 'center' });
        activeChannelBtnRef.current.focus({ preventScroll: true });
        return;
      }
      const box = drawerRef.current;
      if (!box) return;
      const target =
        box.querySelector<HTMLElement>('.track-option.active[data-focusable="true"]') ||
        box.querySelector<HTMLElement>('.track-option[data-focusable="true"]') ||
        box.querySelector<HTMLElement>('[data-focusable="true"]');
      target?.focus({ preventScroll: true });
    }, 35);
    return () => clearTimeout(t);
  }, [drawer]);

  // Auto-focus retry button when playback error overlay appears
  useEffect(() => {
    if (!errorMsg) return;
    const raf = requestAnimationFrame(() => {
      const btn = errorBoxRef.current?.querySelector<HTMLElement>('[data-focusable="true"]');
      btn?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [errorMsg]);

  // Ensure OSD always places focus predictably on Seek Bar (VOD) or Play/Pause (Live) when shown
  useEffect(() => {
    if (!osdVisible || drawer !== 'none' || errorMsg) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && active.closest('.player-osd') && active.getAttribute('data-focusable') === 'true') {
      return;
    }
    const raf = requestAnimationFrame(() => {
      const target =
        item.kind !== 'live' && seekBarRef.current
          ? seekBarRef.current
          : playPauseBtnRef.current;
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [osdVisible, drawer, errorMsg, item.kind]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(''), 2200);
  }, []);

  const handleToggleFav = useCallback(() => {
    if (!onToggleFavorite) return;
    onToggleFavorite();
    showToast(isFavorite ? 'Favorilerden çıkarıldı' : 'Favorilere eklendi');
  }, [onToggleFavorite, isFavorite, showToast]);

  useEffect(() => {
    return () => {
      if (zappingTimerRef.current) clearTimeout(zappingTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Netflix-style 10-second auto-countdown for Next Episode
  useEffect(() => {
    if (!showNextBanner || nextDismissed || !item.nextEpisode || !onPlayNextEpisode) {
      return;
    }
    setNextCountdown(10);
    const interval = setInterval(() => {
      setNextCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          onPlayNextEpisode(item.nextEpisode!);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [showNextBanner, nextDismissed, item.nextEpisode, onPlayNextEpisode]);

  // Fetch Now & Next EPG when showing Live TV compact zapping bar
  useEffect(() => {
    if (item.kind !== 'live' || !account || !zappingVisible) return;
    let cancelled = false;
    fetchShortEpg(account, item.id, playerSettings.useDevProxy, 2)
      .then((entries) => {
        if (!cancelled) setZappingEpg(entries);
      })
      .catch(() => {
        if (!cancelled) setZappingEpg([]);
      });
    return () => {
      cancelled = true;
    };
  }, [account, item.kind, item.id, playerSettings.useDevProxy, zappingVisible]);

  // Body transparency for Samsung AVPlay hardware video plane behind HTML OSD
  useEffect(() => {
    if (useAvPlay) {
      document.body.classList.add('avplay-active');
    }
    return () => {
      document.body.classList.remove('avplay-active');
    };
  }, [useAvPlay]);

  // Initialize & load media engine
  useEffect(() => {
    setErrorMsg('');
    setAudioTracks([]);
    setSubtitleTracks([]);
    setPlaybackState('loading');
    setSubtitleCue('');
    setShowNextBanner(false);
    setNextDismissed(false);
    setNextCountdown(10);
    setZappingEpg([]);
    lastSavedSecRef.current = 0;
    currentTimeRef.current = item.resumePosition || 0;
    cancelZap();
    durationRef.current = 0;
    setCurrentSec(item.resumePosition || 0);
    setDurationSec(item.duration || 0);
    cancelScrub();
    scrubStreakRef.current.count = 0;
    setBufferPercent(0);

    if (zappedSwitchRef.current && item.kind === 'live') {
      zappedSwitchRef.current = false;
      setOsdVisible(false);
      setZappingVisible(true);
      if (zappingTimerRef.current) clearTimeout(zappingTimerRef.current);
      zappingTimerRef.current = setTimeout(() => setZappingVisible(false), 3800);
    }

    const engine = createPlayerEngine(videoRef.current, {
      onStateChange: (state) => {
        setPlaybackState(state);
        if (state === 'loading') setBufferPercent(0);
      },
      onBufferingProgress: (pct) => setBufferPercent(pct),
      onTimeUpdate: (cur, dur) => {
        currentTimeRef.current = cur;
        durationRef.current = dur;
        setCurrentSec(cur);
        if (dur > 0) setDurationSec(dur);

        if (item.kind !== 'live' && dur > 30 && Math.abs(cur - lastSavedSecRef.current) >= 8) {
          lastSavedSecRef.current = cur;
          onProgressSave(item, cur, dur);
        }

        if (item.nextEpisode && dur > 60) setShowNextBanner(dur - cur <= 20);
      },
      onTracksUpdate: (audio, subs) => {
        setAudioTracks(audio);
        setSubtitleTracks(subs);
      },
      onSubtitleCue: (text) => setSubtitleCue(text),
      onStatsUpdate: (s) => setStats(s),
      onError: (msg) => {
        logTv('player-error');
        setErrorMsg(msg);
      },
      onEnded: () => {
        if (item.kind !== 'live' && durationRef.current > 0) {
          currentTimeRef.current = durationRef.current;
          onProgressSave(item, durationRef.current, durationRef.current);
        }
        if (item.nextEpisode) {
          setShowNextBanner(true);
        }
      },
    });

    engineRef.current = engine;

    void engine.load({
      url: item.url,
      fallbackUrl: item.fallbackUrl,
      isLive: item.kind === 'live',
      startPositionSec: item.resumePosition || 0,
      lowLatencyLive: playerSettings.lowLatencyLive,
      aspectRatio,
      preferredAudioLang: playerSettings.preferredAudioLang,
      preferredSubtitleLang: playerSettings.preferredSubtitleLang,
      useDevProxy: playerSettings.useDevProxy,
    });

    const onVisibility = () => {
      if (document.hidden) engine.suspend();
      else engine.restore();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      clearTimeout(zapTimer.current);
      document.removeEventListener('visibilitychange', onVisibility);
      if (item.kind !== 'live' && currentTimeRef.current > 10 && durationRef.current > 30) {
        onProgressSave(item, currentTimeRef.current, durationRef.current);
      }
      engine.destroy();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.url, item.key]);

  useEffect(() => {
    scheduleOsdHide();
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, [scheduleOsdHide]);

  const zapChannel = useCallback(
    (delta: number) => {
      if (item.kind !== 'live' || liveChannels.length < 2 || !onSwitchLiveChannel) return;
      const idx = zapIndex.current ?? liveChannels.findIndex((c) => c.id === item.id);
      if (idx < 0) return;
      const nextIdx = (idx + (delta % liveChannels.length) + liveChannels.length) % liveChannels.length;
      const next = liveChannels[nextIdx];
      cancelZap();
      if (!next || next.id === item.id) return;
      zapIndex.current = nextIdx;
      setZapPreview(next);
      zapTimer.current = setTimeout(() => {
        cancelZap();
        zappedSwitchRef.current = !osdVisible && drawer === 'none';
        onSwitchLiveChannel(next);
      }, 160);
      if (osdVisible || drawer !== 'none') {
        revealOsd();
      }
    },
    [item, liveChannels, onSwitchLiveChannel, osdVisible, drawer, revealOsd, cancelZap]
  );

  const cycleAspectRatio = useCallback(() => {
    const order: Array<'contain' | 'cover' | 'stretch'> = ['contain', 'cover', 'stretch'];
    const next = order[(order.indexOf(aspectRatio) + 1) % order.length];
    setAspectRatio(next);
    engineRef.current?.setAspectRatio(next);
    revealOsd();
  }, [aspectRatio, revealOsd]);

  // Report live playback telemetry to the paired Android phone remote
  useEffect(() => {
    remoteClient.setPlaying({
      key: item.key,
      kind: item.kind,
      title: item.title,
      subtitle: item.subtitle || '',
      poster: item.poster || item.backdrop || '',
      status: playbackState,
      position: currentSec,
      duration: durationSec,
      audio: audioTracks.map((t) => ({ index: t.index, label: t.label, active: t.active })),
      subtitles: subtitleTracks.map((t) => ({ index: t.index, label: t.label, active: t.active })),
      hasNext: Boolean(item.nextEpisode),
      error: errorMsg,
    });
  }, [
    item,
    playbackState,
    currentSec,
    durationSec,
    audioTracks,
    subtitleTracks,
    errorMsg,
  ]);

  useEffect(() => {
    return () => {
      remoteClient.setPlaying(null);
    };
  }, []);

  // Accept playback commands from the paired Android phone remote
  useEffect(() => {
    remoteClient.onPlayerCommand = (cmd) => {
      switch (cmd.op) {
        case 'toggle':
          engineRef.current?.togglePlayPause();
          revealOsd();
          break;
        case 'retry':
          setErrorMsg('');
          void engineRef.current?.load({
            url: item.url,
            fallbackUrl: item.fallbackUrl,
            isLive: item.kind === 'live',
            startPositionSec: currentTimeRef.current,
            lowLatencyLive: playerSettings.lowLatencyLive,
            aspectRatio,
            preferredAudioLang: playerSettings.preferredAudioLang,
            preferredSubtitleLang: playerSettings.preferredSubtitleLang,
            useDevProxy: playerSettings.useDevProxy,
          });
          break;
        case 'next':
          if (item.nextEpisode && onPlayNextEpisode) onPlayNextEpisode(item.nextEpisode);
          break;
        case 'seekBy':
          engineRef.current?.seekBy(cmd.value);
          revealOsd();
          break;
        case 'seekTo':
          engineRef.current?.seekTo(cmd.value);
          revealOsd();
          break;
        case 'audio':
          engineRef.current?.selectAudioTrack(cmd.value);
          revealOsd();
          break;
        case 'subtitle':
          engineRef.current?.selectSubtitleTrack(cmd.value);
          revealOsd();
          break;
        case 'channel':
          zapChannel(cmd.value);
          break;
      }
    };
    return () => {
      remoteClient.onPlayerCommand = null;
    };
  }, [item, playerSettings, aspectRatio, onPlayNextEpisode, revealOsd, zapChannel]);

  // Dedicated TV Remote + Keyboard handling inside Player:
  // - Live TV OK (Enter) SHORT PRESS: Pause/Play (when OSD hidden) or click focused button (when OSD/drawer open)
  // - Live TV OK (Enter) LONG PRESS (>= 380ms): Immediately open Live Channel List drawer!
  // - Live TV LEFT (when OSD hidden): Instant shortcut to Channel List drawer
  // - Live TV UP/DOWN (when OSD hidden) or CH+/CH-: Instant channel switch
  useEffect(() => {
    const clearEnterTimer = () => {
      if (enterHoldTimerRef.current) {
        clearTimeout(enterHoldTimerRef.current);
        enterHoldTimerRef.current = null;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (document.activeElement?.tagName || '').toUpperCase();
      const action = mapKeyEventToAction(e);

      // Let docked TV keyboard handle Back, while still routing D-Pad arrows/OK inside keyboard scope
      if (document.querySelector('[data-focus-scope="keyboard"]')) {
        if (!action || action === 'BACK') return;
        if (action === 'UP' || action === 'DOWN' || action === 'LEFT' || action === 'RIGHT') {
          e.preventDefault();
          e.stopPropagation();
          moveSpatialFocus(action);
        } else if (action === 'ENTER') {
          e.preventDefault();
          e.stopPropagation();
          const cur = document.activeElement as HTMLElement | null;
          if (cur && cur.getAttribute('data-focusable') === 'true') cur.click();
        }
        return;
      }

      // Let user type inside the Channel Drawer search box cleanly
      if (tag === 'INPUT') {
        if (action === 'BACK') {
          e.preventDefault();
          e.stopPropagation();
          closeDrawer();
        } else if (action === 'DOWN' || action === 'UP') {
          e.preventDefault();
          e.stopPropagation();
          moveSpatialFocus(action);
        }
        return;
      }

      if (!action) return;

      e.preventDefault();
      e.stopPropagation();

      const activeEl = document.activeElement as HTMLElement | null;
      const onSeekBar = Boolean(
        drawer === 'none' && seekBarRef.current && activeEl === seekBarRef.current
      );

      if (errorMsg && item.kind === 'live' && (action === 'UP' || action === 'DOWN')) {
        zapChannel(action === 'UP' ? 1 : -1);
        return;
      }
      if (errorMsg && action === 'ENTER' && errorBoxRef.current?.contains(activeEl)) {
        activeEl?.click();
        return;
      }
      if (errorMsg && (action === 'LEFT' || action === 'RIGHT')) {
        moveSpatialFocus(action);
        return;
      }
      if (action === 'ENTER') {
        if (onSeekBar) {
          if (scrubSecRef.current !== null) {
            commitScrub();
          } else {
            engineRef.current?.togglePlayPause();
          }
          revealOsd();
          return;
        }

        if (item.kind === 'live' && liveChannels.length > 0 && drawer === 'none') {
          if (!enterDownActiveRef.current) {
            enterDownActiveRef.current = true;
            enterLongPressedRef.current = false;
            clearEnterTimer();
            enterHoldTimerRef.current = setTimeout(() => {
              enterLongPressedRef.current = true;
              openChannelDrawer();
            }, LONG_PRESS_MS);
          }
          return;
        }

        // Standard Enter press (VOD or inside a drawer)
        revealOsd();
        if ((osdVisible || drawer !== 'none' || errorMsg) && activeEl?.closest('.player-root') && activeEl.getAttribute('data-focusable') === 'true') {
          activeEl.click();
        } else {
          engineRef.current?.togglePlayPause();
        }
        return;
      }

      if (action === 'BACK' || action === 'STOP') {
        if (scrubSecRef.current !== null) {
          cancelScrub();
          revealOsd();
          return;
        }
        if (drawer !== 'none') {
          closeDrawer();
        } else {
          onClose();
        }
        return;
      }

      if (action === 'PLAY_PAUSE') {
        commitScrub();
        engineRef.current?.togglePlayPause();
        revealOsd();
        return;
      }
      if (action === 'PLAY') {
        commitScrub();
        engineRef.current?.play();
        revealOsd();
        return;
      }
      if (action === 'PAUSE') {
        commitScrub();
        engineRef.current?.pause();
        revealOsd();
        return;
      }
      if (action === 'REWIND') {
        if (item.kind !== 'live') {
          setOsdVisible(true);
          requestAnimationFrame(() => seekBarRef.current?.focus({ preventScroll: true }));
          stepScrub(-1);
        }
        return;
      }
      if (action === 'FAST_FORWARD') {
        if (item.kind !== 'live') {
          setOsdVisible(true);
          requestAnimationFrame(() => seekBarRef.current?.focus({ preventScroll: true }));
          stepScrub(1);
        }
        return;
      }
      if (action === 'CHANNEL_UP') {
        zapChannel(1);
        return;
      }
      if (action === 'CHANNEL_DOWN') {
        zapChannel(-1);
        return;
      }
      if (action === 'RED') {
        if (drawer === 'audio') closeDrawer();
        else openDrawer('audio');
        return;
      }
      if (action === 'GREEN') {
        if (drawer === 'subtitle') closeDrawer();
        else openDrawer('subtitle');
        return;
      }
      if (action === 'YELLOW') {
        handleToggleFav();
        return;
      }
      if (action === 'BLUE') {
        cycleAspectRatio();
        return;
      }
      if (action === 'INFO') {
        setZappingVisible(false);
        setOsdVisible((v) => !v);
        return;
      }

      // Direct Seek Bar Left / Right scrubbing when Seek Bar is focused!
      if (onSeekBar && (action === 'LEFT' || action === 'RIGHT')) {
        stepScrub(action === 'RIGHT' ? 1 : -1);
        return;
      }

      // D-Pad navigation when OSD & Drawer are hidden
      if (!osdVisible && drawer === 'none') {
        if (item.kind === 'live') {
          if (action === 'UP') {
            zapChannel(1);
            return;
          }
          if (action === 'DOWN') {
            zapChannel(-1);
            return;
          }
          if (action === 'LEFT' && liveChannels.length > 0) {
            openChannelDrawer();
            return;
          }
          revealOsd();
          return;
        }

        // VOD: LEFT / RIGHT immediately reveals OSD on the Seek Bar and begins scrubbing!
        if (action === 'LEFT' || action === 'RIGHT') {
          setOsdVisible(true);
          requestAnimationFrame(() => seekBarRef.current?.focus({ preventScroll: true }));
          stepScrub(action === 'RIGHT' ? 1 : -1);
          return;
        }
        revealOsd();
        return;
      }

      if (action === 'UP' || action === 'DOWN' || action === 'LEFT' || action === 'RIGHT') {
        if (onSeekBar && scrubSecRef.current !== null) {
          cancelScrub();
        }
        revealOsd();
        moveSpatialFocus(action);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.keyCode !== 13) return;
      if (!enterDownActiveRef.current) return;

      e.preventDefault();
      e.stopPropagation();
      enterDownActiveRef.current = false;
      clearEnterTimer();

      if (enterLongPressedRef.current) {
        enterLongPressedRef.current = false;
        return;
      }

      // Short OK press on Live TV:
      // - If OSD is open and a specific button is focused -> activate that button
      // - Otherwise (watching fullscreen) -> Pause / Play immediately + show OSD!
      const active = document.activeElement as HTMLElement | null;
      if (osdVisible && active && active.getAttribute('data-focusable') === 'true') {
        active.click();
        revealOsd();
      } else {
        engineRef.current?.togglePlayPause();
        revealOsd();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      clearEnterTimer();
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [
    drawer,
    osdVisible,
    item.kind,
    errorMsg,
    liveChannels.length,
    onClose,
    revealOsd,
    zapChannel,
    cycleAspectRatio,
    openChannelDrawer,
    openDrawer,
    closeDrawer,
    stepScrub,
    commitScrub,
    cancelScrub,
    handleToggleFav,
  ]);

  const handleVideoMouseDown = () => {
    if (item.kind !== 'live' || liveChannels.length === 0 || drawer !== 'none') return;
    mouseLongPressedRef.current = false;
    if (mouseHoldTimerRef.current) clearTimeout(mouseHoldTimerRef.current);
    mouseHoldTimerRef.current = setTimeout(() => {
      mouseLongPressedRef.current = true;
      openChannelDrawer();
    }, LONG_PRESS_MS);
  };

  const handleVideoMouseUp = () => {
    if (mouseHoldTimerRef.current) {
      clearTimeout(mouseHoldTimerRef.current);
      mouseHoldTimerRef.current = null;
    }
  };

  const displaySec = scrubSec !== null ? scrubSec : currentSec;
  const scrubDelta = scrubSec !== null ? Math.round(scrubSec - currentSec) : 0;
  const progressPct =
    durationSec > 0 ? Math.min(100, Math.max(0, (displaySec / durationSec) * 100)) : 0;

  const fontSizePx =
    subtitleStyle.fontSize === 'small'
      ? 22
      : subtitleStyle.fontSize === 'medium'
        ? 28
        : subtitleStyle.fontSize === 'large'
          ? 36
          : 44;

  const aspectLabel =
    aspectRatio === 'contain' ? 'Orijinal' : aspectRatio === 'cover' ? 'Kırp (Doldur)' : 'Tam Ekran';

  return (
    <div
      className={`player-root ${useAvPlay ? 'avplay-transparent' : ''}`}
      data-focus-scope="player"
      onMouseMove={revealOsd}
      onMouseDown={handleVideoMouseDown}
      onMouseUp={handleVideoMouseUp}
      onMouseLeave={handleVideoMouseUp}
      onClick={() => {
        if (mouseLongPressedRef.current) {
          mouseLongPressedRef.current = false;
          return;
        }
        if (drawer !== 'none') {
          closeDrawer();
        } else if (!osdVisible) {
          engineRef.current?.togglePlayPause();
          revealOsd();
        } else {
          revealOsd();
        }
      }}
    >
      {/* Hardware AVPlay Surface (Tizen TV) or HTML5 Video Surface (PC Browser) */}
      {useAvPlay ? (
        <object id="av-player" type="application/avplayer" className="avplay-object" />
      ) : (
        <video
          ref={videoRef}
          className="player-video-el"
          playsInline
          autoPlay
          crossOrigin="anonymous"
        />
      )}

      {/* Custom 4K OLED Subtitle Renderer */}
      {subtitleCue && (
        <div
          className="subtitle-stage"
          style={{
            bottom: osdVisible
              ? Math.max(170, subtitleStyle.bottomOffset + 90)
              : subtitleStyle.bottomOffset,
          }}
        >
          <span
            className="subtitle-pill"
            style={{
              fontSize: fontSizePx,
              color: subtitleStyle.color,
              background: `rgba(0, 0, 0, ${subtitleStyle.bgOpacity})`,
            }}
          >
            {subtitleCue}
          </span>
        </div>
      )}

      {/* Loading / Buffering Indicator */}
      {(playbackState === 'loading' || playbackState === 'buffering') && !errorMsg && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 28,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 14,
            pointerEvents: 'none',
          }}
        >
          <div className="spinner" />
          <div
            style={{
              padding: '8px 18px',
              borderRadius: 99,
              background: 'rgba(0,0,0,0.72)',
              fontSize: 15,
              fontWeight: 600,
            }}
          >
            {item.kind === 'live' && !zapPreview && !zappingVisible && !osdVisible && (item.title + ' · ')}
            {bufferPercent > 0 && bufferPercent < 100
              ? `Yükleniyor... %${bufferPercent}`
              : 'Yükleniyor...'}
          </div>
        </div>
      )}

      {/* Error State */}
      {errorMsg && (
        <div
          ref={errorBoxRef}
          data-focus-scope="player-error"
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 40,
            background: 'rgba(0,0,0,0.85)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 36,
            textAlign: 'center',
            gap: 16,
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ fontSize: 22, fontWeight: 800, color: '#ff5c6c' }}>
            Yayın Oynatılamadı
          </div>
          <div style={{ maxWidth: 620, color: '#d0d5e2', lineHeight: 1.5 }}>{errorMsg}</div>
          <div style={{ display: 'flex', gap: 12 }}>
            <button
              type="button"
              data-focusable="true"
              className="btn btn-accent"
              onClick={() => {
                setErrorMsg('');
                void engineRef.current?.load({
                  url: item.url,
                  fallbackUrl: item.fallbackUrl,
                  isLive: item.kind === 'live',
                  startPositionSec: currentSec,
                  lowLatencyLive: playerSettings.lowLatencyLive,
                  aspectRatio,
                  preferredAudioLang: playerSettings.preferredAudioLang,
                  preferredSubtitleLang: playerSettings.preferredSubtitleLang,
                  useDevProxy: playerSettings.useDevProxy,
                });
              }}
            >
              Tekrar Dene
            </button>
            <button
              type="button"
              data-focusable="true"
              className="btn btn-ghost"
              onClick={onClose}
            >
              Geri Dön
            </button>
          </div>
        </div>
      )}

      {/* Player Toast Notification (e.g. Favorite toggled) */}
      {zapPreview && <div className="player-toast">{zapPreview.num} · {zapPreview.name}</div>}
      {toastMsg && !zapPreview && (
        <div className="player-toast">
          <Heart
            size={17}
            color="#ff2a3c"
            fill={toastMsg.includes('eklendi') ? '#ff2a3c' : 'none'}
          />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Live TV Compact Zapping Mini-Bar (Now & Next without dimming full screen) */}
      {zappingVisible && !zapPreview && !osdVisible && drawer === 'none' && item.kind === 'live' && (
        <div className="zapping-bar">
          <SmartImage
            src={item.poster}
            alt={item.title}
            variant="logo"
            className="channel-logo"
            style={{ width: 72, height: 48 }}
            fallback={
              <ChannelBadgeFallback
                name={item.title}
                style={{ width: 72, height: 48, fontSize: 13, borderRadius: 10 }}
              />
            }
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="badge badge-accent">● CANLI</span>
              <span
                style={{
                  fontSize: 22,
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {item.title}
              </span>
              {item.subtitle && (
                <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  {item.subtitle}
                </span>
              )}
            </div>
            {zappingEpg.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  gap: 20,
                  marginTop: 6,
                  fontSize: 13,
                  color: '#d4d9e8',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                <span>
                  <strong style={{ color: '#ff2a3c' }}>Şu an:</strong> {zappingEpg[0].title}
                </span>
                {zappingEpg[1] && (
                  <span style={{ color: 'var(--text-secondary)' }}>
                    <strong>Sonraki:</strong> {zappingEpg[1].title}
                  </span>
                )}
              </div>
            )}
          </div>
          <div
            style={{
              fontSize: 20,
              fontWeight: 800,
              color: 'rgba(255,255,255,0.86)',
              fontVariantNumeric: 'tabular-nums',
              flexShrink: 0,
            }}
          >
            {new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}
          </div>
        </div>
      )}

      {/* Next Episode Auto-Countdown Card */}
      {showNextBanner && !nextDismissed && item.nextEpisode && onPlayNextEpisode && (
        <div
          className="next-ep-card"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#ff2a3c', textTransform: 'uppercase', letterSpacing: 0.8 }}>
              Sonraki Bölüm ({nextCountdown} sn)
            </span>
            <button
              type="button"
              data-focusable="true"
              className="btn btn-ghost btn-sm"
              style={{ height: 30, padding: '0 10px' }}
              onClick={() => setNextDismissed(true)}
            >
              <X size={14} /> İptal
            </button>
          </div>
          <div style={{ fontSize: 17, fontWeight: 800 }}>
            {item.nextEpisode.subtitle || item.nextEpisode.title}
          </div>
          <div className="next-ep-progress">
            <div
              className="next-ep-progress-fill"
              style={{ width: `${Math.max(0, Math.min(100, ((10 - nextCountdown) / 10) * 100))}%` }}
            />
          </div>
          <button
            type="button"
            data-focusable="true"
            className="btn btn-primary"
            onClick={() => onPlayNextEpisode(item.nextEpisode!)}
          >
            <SkipForward size={17} /> Şimdi Oynat
          </button>
        </div>
      )}

      {/* Player OSD */}
      <div
        className={`player-osd ${osdVisible ? '' : 'hidden'}`}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Bar */}
        <div className="osd-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <button
              type="button"
              data-focusable="true"
              className="btn btn-ghost"
              style={{ width: 48, height: 48, padding: 0, borderRadius: '50%' }}
              onClick={onClose}
              title="Geri (ESC / Return)"
            >
              <ArrowLeft size={22} />
            </button>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {item.kind === 'live' && <span className="badge badge-accent">● CANLI</span>}
                <h2 style={{ margin: 0, fontSize: 26, fontWeight: 800 }}>{item.title}</h2>
              </div>
              {item.subtitle && (
                <div style={{ fontSize: 14, color: '#c4cad9', marginTop: 4 }}>{item.subtitle}</div>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {stats?.engine && <span className="badge">{stats.engine}</span>}
            {stats?.resolution && <span className="badge badge-gold">{stats.resolution}</span>}
            {stats?.bitrateKbps && <span className="badge">{stats.bitrateKbps} kbps</span>}
            {stats?.codec && <span className="badge">{stats.codec}</span>}
          </div>
        </div>

        {/* Bottom Controls */}
        <div className="osd-bottom">
          {item.kind !== 'live' && (
            <div className="timeline-wrap">
              <span style={{ fontSize: 14, fontWeight: 700, minWidth: 68 }}>
                {formatClock(displaySec)}
              </span>
              <button
                ref={seekBarRef}
                type="button"
                role="slider"
                aria-label="Zaman Çubuğu (Sağ / Sol ile ileri-geri sar)"
                aria-valuemin={0}
                aria-valuemax={Math.round(durationSec)}
                aria-valuenow={Math.round(displaySec)}
                data-focusable="true"
                data-seekbar="true"
                className={`timeline-bar ${scrubSec !== null ? 'scrubbing' : ''}`}
                onFocus={() => setSeekBarFocused(true)}
                onBlur={() => {
                  setSeekBarFocused(false);
                  if (scrubSecRef.current !== null) cancelScrub();
                }}
                onClick={(e) => {
                  if (e.clientX === 0 && e.clientY === 0) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                  if (durationSec > 0) {
                    cancelScrub();
                    engineRef.current?.seekTo(ratio * durationSec);
                  }
                }}
              >
                <div className="timeline-fill" style={{ width: `${progressPct}%` }} />
                {(scrubSec !== null || seekBarFocused) && durationSec > 0 && (
                  <span
                    className="timeline-preview-pill"
                    style={{ left: `${Math.max(10, Math.min(90, progressPct))}%` }}
                  >
                    {formatClock(displaySec)}
                    {scrubSec !== null
                      ? `${scrubDelta !== 0 ? ` (${scrubDelta > 0 ? '+' : '-'}${formatClock(Math.abs(scrubDelta))})` : ''} • OK: Git`
                      : ' • ◄ ► Seç, OK: Git'}
                  </span>
                )}
              </button>
              <span
                style={{
                  fontSize: 14,
                  color: 'var(--text-secondary)',
                  minWidth: 68,
                  textAlign: 'right',
                }}
              >
                {formatClock(durationSec)}
              </span>
            </div>
          )}

          <div className="osd-controls">
            <div className="osd-btn-group">
              <button
                ref={playPauseBtnRef}
                type="button"
                data-focusable="true"
                className="btn btn-primary"
                onClick={() => engineRef.current?.togglePlayPause()}
              >
                {playbackState === 'paused' ? (
                  <>
                    <Play size={19} fill="currentColor" /> Devam Et
                  </>
                ) : (
                  <>
                    <Pause size={19} fill="currentColor" /> Duraklat
                  </>
                )}
              </button>

              {item.kind !== 'live' && (
                <>
                  <button
                    type="button"
                    data-focusable="true"
                    className="btn btn-ghost"
                    onClick={() => engineRef.current?.seekBy(-15)}
                  >
                    <Rewind size={18} /> -15sn
                  </button>
                  <button
                    type="button"
                    data-focusable="true"
                    className="btn btn-ghost"
                    onClick={() => engineRef.current?.seekBy(15)}
                  >
                    <FastForward size={18} /> +15sn
                  </button>
                </>
              )}

              {item.nextEpisode && onPlayNextEpisode && (
                <button
                  type="button"
                  data-focusable="true"
                  className="btn btn-ghost"
                  onClick={() => onPlayNextEpisode(item.nextEpisode!)}
                >
                  <SkipForward size={18} /> Sonraki Bölüm
                </button>
              )}
            </div>

            <div className="osd-btn-group">
              {item.kind === 'live' && liveChannels.length > 0 && (
                <button
                  type="button"
                  data-focusable="true"
                  className={`btn ${drawer === 'channels' ? 'btn-accent' : 'btn-ghost'}`}
                  onClick={openChannelDrawer}
                  title="OK Basılı Tut / Sol Tuş"
                >
                  <List size={18} /> Kanallar ({liveChannels.length})
                </button>
              )}

              <button
                type="button"
                data-focusable="true"
                className={`btn ${drawer === 'audio' ? 'btn-accent' : 'btn-ghost'}`}
                onClick={() => (drawer === 'audio' ? closeDrawer() : openDrawer('audio'))}
                title="Kırmızı Tuş / A"
              >
                <Volume2 size={18} /> Ses / Dublaj ({audioTracks.length})
              </button>

              <button
                type="button"
                data-focusable="true"
                className={`btn ${drawer === 'subtitle' ? 'btn-accent' : 'btn-ghost'}`}
                onClick={() => (drawer === 'subtitle' ? closeDrawer() : openDrawer('subtitle'))}
                title="Yeşil Tuş / S"
              >
                <Subtitles size={18} /> Altyazı ({subtitleTracks.length})
              </button>

              {onToggleFavorite && (
                <button
                  type="button"
                  data-focusable="true"
                  className="btn btn-ghost"
                  onClick={handleToggleFav}
                  title="Sarı Tuş / F"
                >
                  <Heart
                    size={18}
                    color={isFavorite ? '#ff2a3c' : '#ffffff'}
                    fill={isFavorite ? '#ff2a3c' : 'none'}
                  />
                  {isFavorite ? 'Favori' : 'Favorile'}
                </button>
              )}

              <button
                type="button"
                data-focusable="true"
                className="btn btn-ghost"
                onClick={cycleAspectRatio}
                title="Mavi Tuş / R"
              >
                <Maximize2 size={18} /> {aspectLabel}
              </button>
            </div>
          </div>

          <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.62)' }}>
            {item.kind === 'live'
              ? 'Kumanda: [OK Kısa Bas] Duraklat/Oynat • [OK Basılı Tut / Sol] Hızlı Kanal Listesi • [Yukarı/Aşağı veya CH±] Kanal Değiştir • [Kırmızı/A] Ses • [Yeşil/S] Altyazı'
              : 'Kumanda: [Sol/Sağ] Çubukta Hedef Seç • [OK] O Noktaya Atla / Duraklat • [Geri] İptal / Çıkış • [Kırmızı/A] Ses-Dublaj • [Yeşil/S] Altyazı'}
          </div>
        </div>
      </div>

      {/* Audio / Dubbing Drawer */}
      {drawer === 'audio' && (
        <div
          ref={drawerRef}
          data-focus-scope="player-drawer"
          className="osd-drawer"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: 20 }}>Ses / Dublaj Seçimi</h3>
            <button
              type="button"
              data-focusable="true"
              className="btn btn-ghost btn-sm"
              onClick={closeDrawer}
            >
              Kapat
            </button>
          </div>
          {audioTracks.length === 0 ? (
            <div style={{ color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.5 }}>
              Bu yayında birden fazla ses kanalı bildirilmedi (tek varsayılan ses akışı aktif).
              {!useAvPlay &&
                ' Not: MKV/TS içindeki çoklu ses kanalları Samsung TV AVPlay donanımında tam desteklenir.'}
            </div>
          ) : (
            audioTracks.map((track) => (
              <button
                key={track.id}
                type="button"
                data-focusable="true"
                className={`track-option ${track.active ? 'active' : ''}`}
                onClick={() => engineRef.current?.selectAudioTrack(track.index)}
              >
                <div>
                  <div>{track.label}</div>
                  {track.codec && (
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                      {track.codec}
                    </div>
                  )}
                </div>
                {track.active && <Check size={18} color="#ff2a3c" />}
              </button>
            ))
          )}
        </div>
      )}

      {/* Subtitle & Style Drawer */}
      {drawer === 'subtitle' && (
        <div
          ref={drawerRef}
          data-focus-scope="player-drawer"
          className="osd-drawer"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: 20 }}>Altyazı & Görünüm</h3>
            <button
              type="button"
              data-focusable="true"
              className="btn btn-ghost btn-sm"
              onClick={closeDrawer}
            >
              Kapat
            </button>
          </div>

          <button
            type="button"
            data-focusable="true"
            className={`track-option ${subtitleTracks.every((t) => !t.active) ? 'active' : ''}`}
            onClick={() => engineRef.current?.selectSubtitleTrack(null)}
          >
            <span>Altyazı Kapalı</span>
            {subtitleTracks.every((t) => !t.active) && <Check size={18} color="#ff2a3c" />}
          </button>

          {[...subtitleTracks]
            .sort((a, b) => {
              const rank = (lang: string) => (lang === 'tr' ? 0 : lang === 'en' ? 1 : lang === 'und' ? 3 : 2);
              return rank(a.language) - rank(b.language);
            })
            .map((track) => (
            <button
              key={track.id}
              type="button"
              data-focusable="true"
              className={`track-option ${track.active ? 'active' : ''}`}
              onClick={() => engineRef.current?.selectSubtitleTrack(track.index)}
            >
              <span>{track.label}</span>
              {track.active && <Check size={18} color="#ff2a3c" />}
            </button>
          ))}

          {subtitleTracks.length === 0 && (
            <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              Bu akışta gömülü altyazı bulunamadı.
            </div>
          )}

          <div
            style={{
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div className="field-group">
              <span className="field-label">Boyut</span>
              <div className="chip-row">
                {(
                  [
                    ['small', 'Küçük'],
                    ['medium', 'Orta'],
                    ['large', 'Büyük'],
                    ['xlarge', 'XL'],
                  ] as const
                ).map(([size, lbl]) => (
                  <button
                    key={size}
                    type="button"
                    data-focusable="true"
                    className={`chip-btn ${subtitleStyle.fontSize === size ? 'active' : ''}`}
                    onClick={() => onUpdateSubtitleStyle({ ...subtitleStyle, fontSize: size })}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-group">
              <span className="field-label">Renk</span>
              <div className="chip-row">
                {(
                  [
                    ['#ffffff', 'Beyaz'],
                    ['#ffe066', 'Sarı'],
                    ['#74f0ed', 'Turkuaz'],
                  ] as const
                ).map(([col, lbl]) => (
                  <button
                    key={col}
                    type="button"
                    data-focusable="true"
                    className={`chip-btn ${subtitleStyle.color === col ? 'active' : ''}`}
                    onClick={() => onUpdateSubtitleStyle({ ...subtitleStyle, color: col })}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            {useAvPlay && (
              <div className="field-group">
                <span className="field-label">
                  Altyazı Senkronu: {subtitleStyle.syncOffsetMs} ms
                </span>
                <div className="chip-row">
                  <button
                    type="button"
                    data-focusable="true"
                    className="chip-btn"
                    onClick={() => {
                      const next = subtitleStyle.syncOffsetMs - 250;
                      onUpdateSubtitleStyle({ ...subtitleStyle, syncOffsetMs: next });
                      engineRef.current?.setSubtitleSyncOffset(next);
                    }}
                  >
                    -250ms
                  </button>
                  <button
                    type="button"
                    data-focusable="true"
                    className="chip-btn"
                    onClick={() => {
                      onUpdateSubtitleStyle({ ...subtitleStyle, syncOffsetMs: 0 });
                      engineRef.current?.setSubtitleSyncOffset(0);
                    }}
                  >
                    Sıfırla
                  </button>
                  <button
                    type="button"
                    data-focusable="true"
                    className="chip-btn"
                    onClick={() => {
                      const next = subtitleStyle.syncOffsetMs + 250;
                      onUpdateSubtitleStyle({ ...subtitleStyle, syncOffsetMs: next });
                      engineRef.current?.setSubtitleSyncOffset(next);
                    }}
                  >
                    +250ms
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Full Live Channel Switcher Drawer (Opened by Long-Press OK / Left / Channels button) */}
      {drawer === 'channels' && item.kind === 'live' && (
        <div
          ref={drawerRef}
          data-focus-scope="player-drawer"
          className="osd-drawer osd-drawer-left"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.scrollTop + el.clientHeight >= el.scrollHeight - 400) {
              setChannelLimit((prev) =>
                prev < filteredLiveChannels.length ? prev + 200 : prev
              );
            }
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: 20 }}>
              Hızlı Kanal Listesi ({filteredLiveChannels.length})
            </h3>
            <button
              type="button"
              data-focusable="true"
              className="btn btn-ghost btn-sm"
              onClick={closeDrawer}
            >
              Kapat
            </button>
          </div>

          <CatalogFilterInput
            className="text-input"
            placeholder="Kanal adı veya numara ara..."
            value={channelFilter}
            onChange={changeChannelFilter}
          />

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {filteredLiveChannels.slice(0, channelLimit).map((ch, idx) => {
              const isCurrent = ch.id === item.id;
              return (
                <button
                  key={ch.id}
                  ref={isCurrent ? activeChannelBtnRef : undefined}
                  type="button"
                  data-focusable="true"
                  className={`track-option ${isCurrent ? 'active' : ''}`}
                  style={{ gap: 12, justifyContent: 'flex-start' }}
                  onFocus={() => {
                    if (idx >= channelLimit - 20 && channelLimit < filteredLiveChannels.length) {
                      setChannelLimit((prev) => prev + 200);
                    }
                  }}
                  onClick={() => {
                    onSwitchLiveChannel?.(ch);
                    closeDrawer();
                  }}
                >
                  <SmartImage
                    src={ch.streamIcon}
                    alt={ch.name}
                    variant="logo"
                    className="channel-logo"
                    style={{ width: 40, height: 28 }}
                    fallback={
                      <ChannelBadgeFallback
                        name={ch.name}
                        style={{ width: 40, height: 28, fontSize: 9 }}
                      />
                    }
                  />
                  <span
                    style={{
                      flex: 1,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    #{ch.num} {ch.name}
                  </span>
                  {isCurrent && <Check size={16} color="#ff2a3c" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
