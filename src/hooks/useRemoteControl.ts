import { useEffect } from 'react';

export type RemoteAction =
  | 'UP'
  | 'DOWN'
  | 'LEFT'
  | 'RIGHT'
  | 'ENTER'
  | 'BACK'
  | 'PLAY'
  | 'PAUSE'
  | 'PLAY_PAUSE'
  | 'STOP'
  | 'REWIND'
  | 'FAST_FORWARD'
  | 'CHANNEL_UP'
  | 'CHANNEL_DOWN'
  | 'RED'
  | 'GREEN'
  | 'YELLOW'
  | 'BLUE'
  | 'INFO';

interface TizenTvInputDevice {
  registerKey(name: string): void;
  registerKeyBatch?(names: string[]): void;
}

const SAMSUNG_KEYS = [
  'MediaPlay',
  'MediaPause',
  'MediaPlayPause',
  'MediaStop',
  'MediaRewind',
  'MediaFastForward',
  'ChannelUp',
  'ChannelDown',
  'ColorF0Red',
  'ColorF1Green',
  'ColorF2Yellow',
  'ColorF3Blue',
  'Info',
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
];

let registeredOnce = false;

export function registerTizenRemoteKeys(): void {
  if (registeredOnce) return;
  registeredOnce = true;
  const tizen = (window as unknown as { tizen?: { tvinputdevice?: TizenTvInputDevice } }).tizen;
  const tvInput = tizen?.tvinputdevice;
  if (!tvInput) return;

  try {
    if (tvInput.registerKeyBatch) {
      tvInput.registerKeyBatch(SAMSUNG_KEYS);
    } else {
      for (const k of SAMSUNG_KEYS) {
        try {
          tvInput.registerKey(k);
        } catch {
          // Ignore keys not supported on a specific remote variant
        }
      }
    }
  } catch {
    // Non-Tizen runtime
  }
}

export function mapKeyEventToAction(e: KeyboardEvent): RemoteAction | null {
  const code = e.keyCode;
  const key = e.key;

  if (code === 10009 || key === 'Escape') return 'BACK';
  if (key === 'Backspace') {
    const tag = (document.activeElement?.tagName || '').toUpperCase();
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') return 'BACK';
    return null;
  }

  switch (code) {
    case 38:
      return 'UP';
    case 40:
      return 'DOWN';
    case 37:
      return 'LEFT';
    case 39:
      return 'RIGHT';
    case 13:
      return 'ENTER';
    case 415:
      return 'PLAY';
    case 19:
      return 'PAUSE';
    case 10252:
      return 'PLAY_PAUSE';
    case 413:
      return 'STOP';
    case 412:
      return 'REWIND';
    case 417:
      return 'FAST_FORWARD';
    case 427:
      return 'CHANNEL_UP';
    case 428:
      return 'CHANNEL_DOWN';
    case 403:
      return 'RED';
    case 404:
      return 'GREEN';
    case 405:
      return 'YELLOW';
    case 406:
      return 'BLUE';
    case 457:
      return 'INFO';
    default:
      break;
  }

  // PC keyboard convenience shortcuts when not typing into an input field
  const tag = (document.activeElement?.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA') return null;

  if (key === ' ') return 'PLAY_PAUSE';
  if (key === 'PageUp') return 'CHANNEL_UP';
  if (key === 'PageDown') return 'CHANNEL_DOWN';
  if (key === 'a' || key === 'A') return 'RED';
  if (key === 's' || key === 'S') return 'GREEN';
  if (key === 'f' || key === 'F') return 'YELLOW';
  if (key === 'r' || key === 'R') return 'BLUE';
  if (key === 'i' || key === 'I') return 'INFO';

  return null;
}

function getActiveScopeRoot(): HTMLElement {
  const scopes = Array.from(document.querySelectorAll<HTMLElement>('[data-focus-scope]'));
  if (scopes.length > 0) {
    return scopes[scopes.length - 1];
  }
  return document.body;
}

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  const nodes = Array.from(
    root.querySelectorAll<HTMLElement>('[data-focusable="true"]:not([disabled])')
  );
  return nodes.filter((el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  });
}

/**
 * Netflix-style 2D Geometric Spatial Navigation for TV D-Pad (Up/Down/Left/Right)
 */
export function moveSpatialFocus(direction: 'UP' | 'DOWN' | 'LEFT' | 'RIGHT'): boolean {
  const root = getActiveScopeRoot();
  const candidates = getFocusableElements(root);
  if (candidates.length === 0) return false;

  const active = document.activeElement as HTMLElement | null;
  if (!active || !root.contains(active) || active.getAttribute('data-focusable') !== 'true') {
    candidates[0].focus({ preventScroll: false });
    candidates[0].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    return true;
  }

  const cur = active.getBoundingClientRect();
  const cx = cur.left + cur.width / 2;
  const cy = cur.top + cur.height / 2;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const el of candidates) {
    if (el === active) continue;
    const r = el.getBoundingClientRect();
    const ex = r.left + r.width / 2;
    const ey = r.top + r.height / 2;

    const dx = ex - cx;
    const dy = ey - cy;

    let primary = 0;
    let secondary = 0;
    let valid = false;

    if (direction === 'RIGHT' && dx > 6) {
      valid = true;
      primary = dx;
      secondary = Math.abs(dy);
    } else if (direction === 'LEFT' && dx < -6) {
      valid = true;
      primary = -dx;
      secondary = Math.abs(dy);
    } else if (direction === 'DOWN' && dy > 6) {
      valid = true;
      primary = dy;
      secondary = Math.abs(dx);
    } else if (direction === 'UP' && dy < -6) {
      valid = true;
      primary = -dy;
      secondary = Math.abs(dx);
    }

    if (!valid) continue;

    // Strongly favor aligned items on the same row/column
    const sameAxisBonus =
      (direction === 'LEFT' || direction === 'RIGHT') &&
      r.bottom > cur.top + 8 &&
      r.top < cur.bottom - 8
        ? 0.45
        : (direction === 'UP' || direction === 'DOWN') &&
            r.right > cur.left + 8 &&
            r.left < cur.right - 8
          ? 0.5
          : 1;

    const score = (primary + secondary * 2.6) * sameAxisBonus;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  if (best) {
    best.focus({ preventScroll: true });
    best.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    return true;
  }

  return false;
}

export function useGlobalSpatialNavigation(
  onBack: () => void,
  disabled = false
): void {
  useEffect(() => {
    registerTizenRemoteKeys();
    if (disabled) return;

    const handler = (e: KeyboardEvent) => {
      const tag = (document.activeElement?.tagName || '').toUpperCase();

      // Samsung Tizen native IME Done (65376) & Cancel (65385): exit input cleanly
      if (e.keyCode === 65376 || e.keyCode === 65385) {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        e.preventDefault();
        return;
      }

      const action = mapKeyEventToAction(e);
      if (!action) return;

      if (action === 'BACK') {
        e.preventDefault();
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          return;
        }
        onBack();
        return;
      }

      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        // Allow UP/DOWN to escape single-line inputs smoothly on TV remote
        if (action === 'UP' || action === 'DOWN') {
          e.preventDefault();
          moveSpatialFocus(action);
        }
        return;
      }

      if (action === 'UP' || action === 'DOWN' || action === 'LEFT' || action === 'RIGHT') {
        e.preventDefault();
        moveSpatialFocus(action);
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onBack, disabled]);
}
