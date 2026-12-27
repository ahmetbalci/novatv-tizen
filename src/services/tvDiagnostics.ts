// Keep only timings and fixed event names in memory. Never record URLs, titles or account data.
type TvEvent = 'trailer-open' | 'trailer-playing' | 'trailer-error' | 'trailer-close' |
  'search-ready' | 'catalog-refresh' | 'refresh-failed' | 'detail-error' |
  'catalog-start' | 'catalog-ready' | 'catalog-error' | 'player-open' |
  'player-error' | 'player-close' | 'player-return' | 'focus-fallback' | 'slow-navigation' |
  'stream-retry' | 'stream-ready' | 'seek-ready' | 'avplay-release' | 'seek-error' | 'avplay-stop-error' | 'avplay-close-error' | 'runtime-error' | 'promise-error' | 'storage-error';

const events: { at: number; event: TvEvent; ms?: number }[] = [];

export function logTv(event: TvEvent, started?: number) {
  if (events.length >= 120) events.shift();
  events.push({ at: Date.now(), event, ms: started === undefined ? undefined : Math.round(performance.now() - started) });
}

declare global {
  interface Window {
    __NOVATV_LOG__?: typeof events;
  }
}

window.__NOVATV_LOG__ = events;
window.addEventListener('error', () => logTv('runtime-error'));
window.addEventListener('unhandledrejection', () => logTv('promise-error'));
