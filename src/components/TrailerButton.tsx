import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Pause, Play, RotateCcw, Youtube } from 'lucide-react';
import { mapKeyEventToAction } from '../hooks/useRemoteControl';
import { isTizenRuntime } from '../services/urlParser';
import { OTA_BASE_URL } from '../services/otaUpdater';
import { trailerSearch, turkishTrailerId, type Trailer } from '../services/trailer';
import { logTv } from '../services/tvDiagnostics';
import { QrSvg } from './QrSvg';

interface Props {
  title: string;
  year?: string;
  series: boolean;
  loading: boolean;
  trailer?: Trailer;
}

type Phase = 'checking' | 'missing' | 'unverified' | 'opening' | 'playing' | 'paused' | 'buffering' | 'error';
type Command = 'play' | 'pause' | 'toggle';

const page = 'trailer-player-v1.html';
const playerUrl = !isTizenRuntime() && /^https?:$/.test(location.protocol)
  ? new URL(page, location.href)
  : new URL(OTA_BASE_URL + '/' + page);

export function TrailerButton(props: Props) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const button = useRef<HTMLButtonElement>(null);

  return (
    <>
      <button ref={button} type="button" className="btn btn-ghost trailer-button"
        data-focusable="true" onClick={() => setOpen(true)}>
        <Youtube size={25} aria-hidden="true" /> Türkçe Fragman
      </button>
      {open && createPortal(
        <TrailerDialog {...props} onClose={close} trigger={button} />, document.body
      )}
    </>
  );
}

function TrailerDialog({ title, year, series, loading, trailer, trigger, onClose }: Props & {
  trigger: React.RefObject<HTMLButtonElement>;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('checking');
  const [video, setVideo] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  const started = useRef(0);
  const played = useRef(false);
  const embedded = !!video && phase !== 'error';
  const fallback = phase === 'missing' || phase === 'unverified' || phase === 'error';
  const send = useCallback((command: Command) => port.current?.postMessage(command), []);

  // The existing detail dialog stays mounted. Never enter the main video
  // engine or touch progress, watch history, season selection or catalog state.
  useLayoutEffect(() => {
    const previous = trigger.current;
    started.current = performance.now();
    logTv('trailer-open');
    const key = (event: KeyboardEvent) => {
      const action = mapKeyEventToAction(event);
      if (!action) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (action === 'BACK' || action === 'STOP') return onClose();
      if (action === 'PLAY') return send('play');
      if (action === 'PAUSE') return send('pause');
      if (action === 'PLAY_PAUSE') return send('toggle');
      const buttons = dialog.current?.querySelectorAll<HTMLButtonElement>('button');
      if (!buttons?.length) return;
      if (action === 'LEFT' || action === 'UP') buttons[0].focus();
      if (action === 'RIGHT' || action === 'DOWN') buttons[buttons.length - 1].focus();
      if (action === 'ENTER') {
        const selected = document.activeElement;
        if (selected instanceof HTMLButtonElement && dialog.current?.contains(selected)) selected.click();
        else buttons[0].click();
      }
    };
    const hide = () => { if (document.hidden) send('pause'); };
    // A pointer click inside YouTube can move focus into another origin.
    // Return the next remote key to the TV controls without covering the player.
    let raf = 0;
    const restoreControls = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!document.hidden && document.activeElement === frame.current) {
          dialog.current?.querySelector('button')?.focus({ preventScroll: true });
        }
      });
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', restoreControls);
    document.addEventListener('visibilitychange', hide);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', restoreControls);
      document.removeEventListener('visibilitychange', hide);
      port.current?.close();
      port.current = null;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
      logTv('trailer-close');
    };
  }, [onClose, send, trigger]);

  useLayoutEffect(() => {
    dialog.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [embedded, fallback, phase === 'unverified']);

  useEffect(() => {
    if (phase !== 'checking' || (loading && !trailer?.turkish)) return;
    if (!trailer) {
      setPhase('missing');
      return;
    }
    let cancelled = false;
    const controller = typeof AbortController === 'undefined' ? null : new AbortController();
    const timer = setTimeout(() => controller?.abort(), 1800);
    turkishTrailerId(trailer, controller?.signal).then(id => {
      if (cancelled) return;
      if (id) {
        setVideo(id);
        setPhase('opening');
      } else setPhase('unverified');
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [phase, trailer, loading]);

  const fail = useCallback(() => {
    port.current?.close();
    port.current = null;
    logTv('trailer-error', started.current);
    setPhase('error');
  }, []);

  useEffect(() => {
    if (phase !== 'opening' && phase !== 'buffering') return;
    const timeout = setTimeout(fail, 15000);
    return () => clearTimeout(timeout);
  }, [phase, fail]);

  const connect = () => {
    const target = frame.current?.contentWindow;
    if (!target || !video) return;
    try {
      const channel = new MessageChannel();
      port.current?.close();
      port.current = channel.port1;
      channel.port1.onmessage = event => {
        if (port.current !== channel.port1) return;
        switch (event.data) {
          case 'ready':
            setPhase(old => old === 'opening' ? 'paused' : old);
            break;
          case 'playing':
            if (document.hidden) send('pause');
            if (!played.current) logTv('trailer-playing', started.current);
            played.current = true;
            setPhase('playing');
            break;
          case 'paused': setPhase('paused'); break;
          case 'buffering': setPhase('buffering'); break;
          case 'ended': onClose(); break;
          case 'error': fail(); break;
        }
      };
      target.postMessage({ type: 'novatv-trailer', id: video }, playerUrl.origin, [channel.port2]);
    } catch {
      fail();
    }
  };

  return (
    <div ref={dialog} className="trailer-dialog" role="dialog" aria-modal="true"
      data-focus-scope="trailer" aria-label={title + ' fragmanı'}>
      {embedded ? (
        <iframe ref={frame} className="trailer-frame" src={playerUrl.href} tabIndex={-1}
          title={title + ' fragmanı'} allow="autoplay; encrypted-media; picture-in-picture"
          onLoad={connect} onError={fail} />
      ) : (
        <div className="trailer-message">
          {fallback ? (
            <>
              <h2>{phase === 'error' ? 'Fragman burada oynatılamadı' :
                phase === 'missing' ? 'Fragman bağlantısı bulunamadı' : 'Fragmanın Türkçe olduğu doğrulanamadı'}</h2>
              {phase === 'unverified' && <p>Mevcut fragmanı burada açabilirsin. Varsa Türkçe altyazı gösterilir.</p>}
              <QrSvg value={trailerSearch(title, year, series)} size={250} label="Telefonda Türkçe fragman ara" />
              <p>Telefonda Türkçe fragman aramak için kodu okutabilirsin.</p>
            </>
          ) : <><div className="spinner" /><p>Türkçe fragman aranıyor…</p></>}
        </div>
      )}
      <div className="trailer-controls">
        <strong>{title}</strong>
        {embedded && (
          <button type="button" className="btn btn-ghost" data-focusable="true" onClick={() => send('toggle')}>
            {phase === 'playing' ? <><Pause size={22} /> Duraklat</> :
              <><Play size={22} /> {phase === 'paused' ? 'Oynat' : 'Yükleniyor…'}</>}
          </button>
        )}
        {phase === 'unverified' && trailer && (
          <button type="button" className="btn btn-ghost" data-focusable="true"
            onClick={() => { setVideo(trailer.id); setPhase('opening'); }}>
            <Play size={22} /> Mevcut fragmanı oynat
          </button>
        )}
        {phase === 'error' && (
          <button type="button" className="btn btn-ghost" data-focusable="true"
            onClick={() => setPhase('opening')}><RotateCcw size={22} /> Tekrar dene</button>
        )}
        <button type="button" className="btn btn-primary" data-focusable="true" onClick={onClose}>
          <ArrowLeft size={22} /> Detaya dön
        </button>
      </div>
    </div>
  );
}
