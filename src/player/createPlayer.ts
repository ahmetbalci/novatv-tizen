import { isTizenRuntime } from '../services/urlParser';
import { TizenAvPlayEngine } from './tizenAvPlay';
import type { PlayerCallbacks, PlayerEngine } from './types';
import { WebHybridPlayerEngine } from './webPlayer';

export function createPlayerEngine(
  videoEl: HTMLVideoElement | null,
  callbacks: PlayerCallbacks
): PlayerEngine {
  if (isTizenRuntime() && typeof window !== 'undefined' && window.webapis?.avplay) {
    return new TizenAvPlayEngine(callbacks);
  }
  if (!videoEl) {
    throw new Error('Video elementi bulunamadı.');
  }
  return new WebHybridPlayerEngine(videoEl, callbacks);
}
