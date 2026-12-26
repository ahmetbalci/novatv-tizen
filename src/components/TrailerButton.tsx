import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Youtube } from 'lucide-react';
import { openYouTube, trailerLink, trailerSearch, type Trailer } from '../services/trailer';
import { QrSvg } from './QrSvg';

interface Props {
  title: string;
  year?: string;
  series: boolean;
  trailer?: Trailer;
}

export function TrailerButton({ title, year, series, trailer }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const [fallback, setFallback] = useState('');

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!fallback) return;
    close.current?.focus({ preventScroll: true });
    const back = (event: KeyboardEvent) => {
      if (event.keyCode !== 10009 && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setFallback('');
    };
    window.addEventListener('keydown', back, true);
    return () => {
      window.removeEventListener('keydown', back, true);
      button.current?.focus({ preventScroll: true });
    };
  }, [fallback]);

  const launch = async () => {
    if (request.current) return;
    const search = trailerSearch(title, year, series);
    let url = search;
    if (trailer?.turkish) {
      url = await trailerLink(trailer, search);
    } else if (trailer && typeof AbortController !== 'undefined') {
      const controller = new AbortController();
      request.current = controller;
      setChecking(true);
      const timeout = setTimeout(() => controller.abort(), 1800);
      try {
        url = await trailerLink(trailer, search, controller.signal);
      } finally {
        clearTimeout(timeout);
        request.current = null;
      }
      if (!button.current) return;
      setChecking(false);
      if (document.hidden || document.activeElement !== button.current) return;
    }
    if (!button.current || document.hidden) return;
    openYouTube(url, () => {
      if (button.current && document.activeElement === button.current && !document.querySelector('.player-root')) setFallback(url);
    });
  };

  return (
    <>
      <button ref={button} type="button" className="btn btn-ghost trailer-button"
        data-focusable="true" aria-busy={checking}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          void launch();
        }}>
        <Youtube size={25} aria-hidden="true" />
        {checking ? 'Aranıyor…' : 'Türkçe Fragman'}
      </button>
      {fallback && createPortal(
        <div className="modal-backdrop trailer-fallback" data-focus-scope="trailer"
          role="dialog" aria-modal="true" aria-label="Türkçe fragman">
          <div className="modal-card">
            <h2>YouTube açılamadı</h2>
            <p>Türkçe fragman için kodu telefonunun kamerasıyla okut.</p>
            <QrSvg value={fallback} size={300} label="YouTube Türkçe fragman bağlantısı" />
            <button ref={close} type="button" className="btn btn-primary"
              data-focusable="true" onClick={() => setFallback('')}>Detaya dön</button>
          </div>
        </div>, document.body
      )}
    </>
  );
}
