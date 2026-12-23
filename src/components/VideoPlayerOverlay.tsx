import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  FastForward,
  List,
  Maximize2,
  Pause,
  Play,
  Radio,
  Rewind,
  SkipForward,
  Subtitles,
  Volume2,
} from 'lucide-react';
import type {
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
import { isTizenRuntime } from '../services/urlParser';
import { mapKeyEventToAction, moveSpatialFocus } from '../hooks/useRemoteControl';
import { remoteClient } from '../remote/remoteClient';
import { ChannelBadgeFallback, SmartImage } from './SmartImage';

interface VideoPlayerOverlayProps {
  item: PlayableItem;
  liveChannels?: LiveChannel[];
  playerSettings: PlayerSettings;
  subtitleStyle: SubtitleStyle;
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
  item,
  liveChannels = [],
  playerSettings,
  subtitleStyle,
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

  const [playbackState, setPlaybackState] = useState<PlaybackState>('loading');
  const [bufferPercent, setBufferPercent] = useState(0);
  const [currentSec, setCurrentSec] = useState(item.resumePosition || 0);
  const [durationSec, setDurationSec] = useState(item.duration || 0);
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

  const useAvPlay = isTizenRuntime() && Boolean(window.webapis?.avplay);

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
      if (drawer === 'none') {
        setOsdVisible(false);
      }
    }, 4500);
  }, [drawer]);

  const revealOsd = useCallback(() => {
    setOsdVisible(true);
    scheduleOsdHide();
  }, [scheduleOsdHide]);

  const openChannelDrawer = useCallback(() => {
    if (item.kind !== 'live' || liveChannels.length === 0) return;
    const currentIdx = liveChannels.findIndex((c) => c.id === item.id);
    if (currentIdx >= channelLimit - 20) {
      setChannelLimit(currentIdx + 120);
    }
    setOsdVisible(true);
    setDrawer((prev) => (prev === 'channels' ? 'none' : 'channels'));
  }, [item.kind, item.id, liveChannels, channelLimit]);

  // Auto-focus currently playing channel when channel drawer opens
  useEffect(() => {
    if (drawer === 'channels') {
      const t = setTimeout(() => {
        activeChannelBtnRef.current?.scrollIntoView({ behavior: 'auto', block: 'center' });
        activeChannelBtnRef.current?.focus({ preventScroll: true });
      }, 40);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [drawer]);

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
    setPlaybackState('loading');
    setSubtitleCue('');
    setShowNextBanner(false);
    lastSavedSecRef.current = 0;

    const engine = createPlayerEngine(videoRef.current, {
      onStateChange: (state) => setPlaybackState(state),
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

        if (item.nextEpisode && dur > 60 && dur - cur <= 25) {
          setShowNextBanner(true);
        }
      },
      onTracksUpdate: (audio, subs) => {
        setAudioTracks(audio);
        setSubtitleTracks(subs);
      },
      onSubtitleCue: (text) => setSubtitleCue(text),
      onStatsUpdate: (s) => setStats(s),
      onError: (msg) => setErrorMsg(msg),
      onEnded: () => {
        if (item.kind !== 'live' && durationRef.current > 0) {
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
      const idx = liveChannels.findIndex((c) => c.id === item.id);
      if (idx < 0) return;
      const nextIdx = (idx + delta + liveChannels.length) % liveChannels.length;
      onSwitchLiveChannel(liveChannels[nextIdx]);
      revealOsd();
    },
    [item, liveChannels, onSwitchLiveChannel, revealOsd]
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

      // Let user type inside the Channel Drawer search box cleanly
      if (tag === 'INPUT') {
        if (action === 'BACK') {
          e.preventDefault();
          e.stopPropagation();
          setDrawer('none');
          revealOsd();
        } else if (action === 'DOWN') {
          e.preventDefault();
          e.stopPropagation();
          moveSpatialFocus('DOWN');
        }
        return;
      }

      if (!action) return;

      e.preventDefault();
      e.stopPropagation();

      if (action === 'ENTER') {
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
        const active = document.activeElement as HTMLElement | null;
        if (active && active.getAttribute('data-focusable') === 'true') {
          active.click();
        } else {
          engineRef.current?.togglePlayPause();
        }
        return;
      }

      if (action === 'BACK' || action === 'STOP') {
        if (drawer !== 'none') {
          setDrawer('none');
          revealOsd();
        } else {
          onClose();
        }
        return;
      }

      if (action === 'PLAY_PAUSE') {
        engineRef.current?.togglePlayPause();
        revealOsd();
        return;
      }
      if (action === 'PLAY') {
        engineRef.current?.play();
        revealOsd();
        return;
      }
      if (action === 'PAUSE') {
        engineRef.current?.pause();
        revealOsd();
        return;
      }
      if (action === 'REWIND') {
        engineRef.current?.seekBy(-30);
        revealOsd();
        return;
      }
      if (action === 'FAST_FORWARD') {
        engineRef.current?.seekBy(30);
        revealOsd();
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
        setOsdVisible(true);
        setDrawer((d) => (d === 'audio' ? 'none' : 'audio'));
        return;
      }
      if (action === 'GREEN') {
        setOsdVisible(true);
        setDrawer((d) => (d === 'subtitle' ? 'none' : 'subtitle'));
        return;
      }
      if (action === 'BLUE') {
        cycleAspectRatio();
        return;
      }
      if (action === 'INFO') {
        setOsdVisible((v) => !v);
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

        if (action === 'LEFT') {
          engineRef.current?.seekBy(-15);
          revealOsd();
          return;
        }
        if (action === 'RIGHT') {
          engineRef.current?.seekBy(15);
          revealOsd();
          return;
        }
        revealOsd();
        return;
      }

      if (action === 'UP' || action === 'DOWN' || action === 'LEFT' || action === 'RIGHT') {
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
    liveChannels.length,
    onClose,
    revealOsd,
    zapChannel,
    cycleAspectRatio,
    openChannelDrawer,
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

  const progressPct =
    durationSec > 0 ? Math.min(100, Math.max(0, (currentSec / durationSec) * 100)) : 0;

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
          setDrawer('none');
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
            {bufferPercent > 0 && bufferPercent < 100
              ? `Yükleniyor... %${bufferPercent}`
              : 'Yükleniyor...'}
          </div>
        </div>
      )}

      {/* Error State */}
      {errorMsg && (
        <div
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

      {/* Next Episode Card */}
      {showNextBanner && item.nextEpisode && onPlayNextEpisode && (
        <div
          style={{
            position: 'absolute',
            right: 48,
            bottom: 156,
            zIndex: 38,
            padding: 18,
            borderRadius: 16,
            background: 'rgba(14, 15, 24, 0.94)',
            border: '1px solid var(--border-strong)',
            display: 'flex',
            alignItems: 'center',
            gap: 16,
            boxShadow: '0 16px 40px rgba(0,0,0,0.8)',
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
              Sonraki Bölüm Hazır
            </div>
            <div style={{ fontSize: 16, fontWeight: 800, marginTop: 3 }}>
              {item.nextEpisode.subtitle || item.nextEpisode.title}
            </div>
          </div>
          <button
            type="button"
            data-focusable="true"
            className="btn btn-primary btn-sm"
            onClick={() => onPlayNextEpisode(item.nextEpisode!)}
          >
            <SkipForward size={16} /> Oynat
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
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <span style={{ fontSize: 14, fontWeight: 700, minWidth: 64 }}>
                {formatClock(currentSec)}
              </span>
              <div
                className="timeline-bar"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                  if (durationSec > 0) engineRef.current?.seekTo(ratio * durationSec);
                }}
              >
                <div className="timeline-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <span
                style={{
                  fontSize: 14,
                  color: 'var(--text-secondary)',
                  minWidth: 64,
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
                onClick={() => setDrawer((d) => (d === 'audio' ? 'none' : 'audio'))}
                title="Kırmızı Tuş / A"
              >
                <Volume2 size={18} /> Ses / Dublaj ({audioTracks.length})
              </button>

              <button
                type="button"
                data-focusable="true"
                className={`btn ${drawer === 'subtitle' ? 'btn-accent' : 'btn-ghost'}`}
                onClick={() => setDrawer((d) => (d === 'subtitle' ? 'none' : 'subtitle'))}
                title="Yeşil Tuş / S"
              >
                <Subtitles size={18} /> Altyazı ({subtitleTracks.length})
              </button>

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
              : 'Kumanda: [OK/Space] Duraklat/Oynat • [Sol/Sağ] ±15sn Sar • [Kırmızı/A] Ses-Dublaj • [Yeşil/S] Altyazı • [Mavi/R] Oran • [Geri/ESC] Çıkış'}
          </div>
        </div>
      </div>

      {/* Audio / Dubbing Drawer */}
      {drawer === 'audio' && (
        <div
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
              onClick={() => setDrawer('none')}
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
              onClick={() => setDrawer('none')}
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

          {subtitleTracks.map((track) => (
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
          className="osd-drawer"
          style={{ left: 36, right: 'auto', width: 460 }}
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
              onClick={() => setDrawer('none')}
            >
              Kapat
            </button>
          </div>

          <input
            type="text"
            data-focusable="true"
            className="text-input"
            placeholder="Kanal adı veya numara ara..."
            value={channelFilter}
            onChange={(e) => {
              setChannelFilter(e.target.value);
              setChannelLimit(250);
            }}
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
                    setDrawer('none');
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
