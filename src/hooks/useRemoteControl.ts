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

interface CandidateRect {
  el: HTMLElement;
  rect: DOMRect;
  cx: number;
  cy: number;
}

let lastMainFocus: HTMLElement | null = null;

export function getLastMainFocus(): HTMLElement | null {
  return lastMainFocus;
}

export function clearLastMainFocus(): void {
  lastMainFocus = null;
}

export function isVisibleFocusable(el: HTMLElement | null, root: HTMLElement = document.body): el is HTMLElement {
  if (!el || !el.isConnected || !root.contains(el)) return false;
  if (el.getAttribute('data-focusable') !== 'true' || el.hasAttribute('disabled')) return false;
  return el.offsetWidth > 0 || el.offsetHeight > 0;
}

function focusElementInstant(el: HTMLElement): void {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
}

export function focusMainContent(): boolean {
  const main = document.querySelector<HTMLElement>('.main-content');
  if (!main) return false;
  const activeCat = main.querySelector<HTMLElement>('.cat-item.active[data-focusable="true"]');
  if (isVisibleFocusable(activeCat, main)) {
    focusElementInstant(activeCat);
    return true;
  }
  const first = main.querySelector<HTMLElement>('[data-focusable="true"]:not([disabled])');
  if (isVisibleFocusable(first, main)) {
    focusElementInstant(first);
    return true;
  }
  return false;
}

function getActiveScopeRoot(): HTMLElement {
  const scopes = document.querySelectorAll<HTMLElement>('[data-focus-scope]');
  if (scopes.length > 0) {
    return scopes[scopes.length - 1];
  }
  return document.body;
}

function getFocusableCandidates(root: HTMLElement): CandidateRect[] {
  const nodes = root.querySelectorAll<HTMLElement>('[data-focusable="true"]:not([disabled])');
  const out: CandidateRect[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (el.offsetWidth === 0 && el.offsetHeight === 0) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    out.push({
      el,
      rect,
      cx: rect.left + rect.width * 0.5,
      cy: rect.top + rect.height * 0.5,
    });
  }
  return out;
}

function pickBestGeometric(
  active: HTMLElement,
  cur: DOMRect,
  candidates: CandidateRect[],
  direction: 'UP' | 'DOWN' | 'LEFT' | 'RIGHT'
): HTMLElement | null {
  const cx = cur.left + cur.width * 0.5;
  const cy = cur.top + cur.height * 0.5;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.el === active) continue;

    const dx = c.cx - cx;
    const dy = c.cy - cy;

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

    const r = c.rect;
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
      best = c.el;
    }
  }

  return best;
}

function pickCategoryInPanel(panel: HTMLElement, referenceCy: number): HTMLElement | null {
  const activeCat = panel.querySelector<HTMLElement>('.cat-item.active[data-focusable="true"]');
  if (isVisibleFocusable(activeCat, panel)) {
    return activeCat;
  }
  const cats = getFocusableCandidates(panel);
  if (cats.length === 0) return null;
  let closest = cats[0].el;
  let minDist = Math.abs(cats[0].cy - referenceCy);
  for (let i = 1; i < cats.length; i++) {
    const d = Math.abs(cats[i].cy - referenceCy);
    if (d < minDist) {
      minDist = d;
      closest = cats[i].el;
    }
  }
  return closest;
}

/**
 * Fast, zone-aware 2D Geometric Spatial Navigation for Samsung Tizen TV D-Pad
 */
export function moveSpatialFocus(direction: 'UP' | 'DOWN' | 'LEFT' | 'RIGHT'): boolean {
  const root = getActiveScopeRoot();
  const active = document.activeElement as HTMLElement | null;

  // Recover lost focus smartly (e.g. after closing a modal/player) — NEVER jump blindly to sidebar top!
  if (!isVisibleFocusable(active, root)) {
    if (root === document.body) {
      if (isVisibleFocusable(lastMainFocus, root)) {
        focusElementInstant(lastMainFocus);
        return true;
      }
      if (focusMainContent()) return true;
      const activeNav = document.querySelector<HTMLElement>('.sidebar .nav-btn.active[data-focusable="true"]');
      if (isVisibleFocusable(activeNav, root)) {
        focusElementInstant(activeNav);
        return true;
      }
    }
    const candidates = getFocusableCandidates(root);
    if (candidates.length === 0) return false;
    focusElementInstant(candidates[0].el);
    return true;
  }

  const cur = active.getBoundingClientRect();
  const curCy = cur.top + cur.height * 0.5;
  const inSidebar = Boolean(active.closest('.sidebar'));

  // Leaving Sidebar with RIGHT -> restore last focused content item or active category
  if (inSidebar && direction === 'RIGHT') {
    const main = document.querySelector<HTMLElement>('.main-content');
    if (main && isVisibleFocusable(lastMainFocus, main)) {
      focusElementInstant(lastMainFocus);
      return true;
    }
    if (focusMainContent()) return true;
  }

  // Moving LEFT from first column of Movies/Series poster grid -> land on Categories panel first
  if (direction === 'LEFT' && root === document.body) {
    const posterGrid = active.closest<HTMLElement>('.poster-grid');
    if (posterGrid) {
      const gridCandidates = getFocusableCandidates(posterGrid);
      const leftInGrid = pickBestGeometric(active, cur, gridCandidates, 'LEFT');
      if (leftInGrid) {
        focusElementInstant(leftInGrid);
        return true;
      }
      const catPanel = posterGrid
        .closest('.catalog-layout')
        ?.querySelector<HTMLElement>('.panel-box');
      if (catPanel) {
        const targetCat = pickCategoryInPanel(catPanel, curCy);
        if (targetCat) {
          focusElementInstant(targetCat);
          return true;
        }
      }
    }

    // Moving LEFT from Live TV channel list -> land on Live TV Categories column first
    const liveLayout = active.closest<HTMLElement>('.live-layout');
    if (liveLayout && active.classList.contains('channel-row')) {
      const firstCol = liveLayout.querySelector<HTMLElement>('.panel-box');
      if (firstCol && !firstCol.contains(active)) {
        const targetCat = pickCategoryInPanel(firstCol, curCy);
        if (targetCat) {
          focusElementInstant(targetCat);
          return true;
        }
      }
    }
  }

  const candidates = getFocusableCandidates(root);
  if (candidates.length === 0) return false;

  let best = pickBestGeometric(active, cur, candidates, direction);

  // Entering Sidebar with LEFT -> always land on the active section button (e.g. Filmler), not top!
  if (best && direction === 'LEFT' && !inSidebar && best.closest('.sidebar')) {
    const activeNav = document.querySelector<HTMLElement>('.sidebar .nav-btn.active[data-focusable="true"]');
    if (isVisibleFocusable(activeNav, root)) {
      best = activeNav;
    }
  }

  if (best) {
    focusElementInstant(best);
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

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        target.getAttribute('data-focusable') === 'true' &&
        target.closest('.main-content') &&
        !target.closest('[data-focus-scope]')
      ) {
        lastMainFocus = target;
      }
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  useEffect(() => {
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
        const isReadOnlyTvInput =
          document.activeElement instanceof HTMLInputElement && document.activeElement.readOnly;
        // Allow UP/DOWN (and LEFT/RIGHT on readOnly TV inputs) to navigate smoothly on TV remote
        if (
          action === 'UP' ||
          action === 'DOWN' ||
          (isReadOnlyTvInput && (action === 'LEFT' || action === 'RIGHT'))
        ) {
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
