import { logTv } from '../services/tvDiagnostics';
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

let lastGridCard: HTMLElement | null = null;
let lastMainFocus: HTMLElement | null = null;

export function getLastMainFocus(): HTMLElement | null {
  return lastMainFocus;
}

export function clearLastMainFocus(): void {
  lastGridCard = null;
  lastMainFocus = null;
  verticalOrigin = null;
}

export function isVisibleFocusable(el: HTMLElement | null, root: HTMLElement = document.body): el is HTMLElement {
  if (!el || !el.isConnected || !root.contains(el)) return false;
  if (el.getAttribute('data-focusable') !== 'true' || el.hasAttribute('disabled')) return false;
  return el.offsetWidth > 0 || el.offsetHeight > 0;
}

// Some Tizen builds ignore scroll-margin in scrollIntoView. Measure the
// unscaled card against both scrollports, reserving space for the focus ring.
let verticalOrigin: { last: HTMLElement; x: number } | null = null;
const scrollFrames = new WeakMap<HTMLElement, number>();

function scrollToCard(box: HTMLElement, axis: 'scrollTop' | 'scrollLeft', delta: number, animate: boolean) {
  const frame = scrollFrames.get(box);
  if (frame !== undefined) cancelAnimationFrame(frame);
  scrollFrames.delete(box);
  if (Math.abs(delta) < 1) return;
  const from = box[axis];
  const repeating = frame !== undefined && axis === 'scrollLeft' && box.closest('.home-rails');
  if (!animate || (frame !== undefined && !repeating) || Math.abs(delta) > 650 ||
      document.body.classList.contains('legacy-tv') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    box[axis] = from + delta;
    return;
  }
  const duration = repeating ? 85 : 130;
  const start = performance.now();
  const step = () => {
    const t = Math.min(1, (performance.now() - start) / duration);
    box[axis] = from + delta * (1 - (1 - t) ** 3);
    if (t < 1) scrollFrames.set(box, requestAnimationFrame(step));
    else scrollFrames.delete(box);
  };
  scrollFrames.set(box, requestAnimationFrame(step));
}

export function focusAndReveal(el: HTMLElement, animate = false): void {
  const main = el.closest<HTMLElement>('.main-content');
  const rail = el.closest<HTMLElement>('.rail-row');
  if (main && (rail || el.closest('.poster-grid'))) {
    const rect = el.getBoundingClientRect();
    const bounds = main.getBoundingClientRect();
    const row = rail?.getBoundingClientRect();
    const top = rect.top - bounds.top - 36;
    const bottom = rect.bottom - bounds.bottom + 36;
    const first = el.matches('.library-page section:first-of-type .wide-card');
    const dy = first ? -main.scrollTop : top < 0 ? top : Math.max(0, bottom);
    el.focus({ preventScroll: true });
    if (rail && row) {
      const rank = el.closest('.top10-item');
      const left = (rank ? rank.getBoundingClientRect().left : rect.left) - row.left - 14;
      const right = rect.right - row.right + 14;
      scrollToCard(rail, 'scrollLeft', left < 0 ? left : Math.max(0, right), animate);
    }
    scrollToCard(main, 'scrollTop', dy, animate);
    return;
  }
  el.focus({ preventScroll: true });
  el.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
}

export function focusMainContent(): boolean {
  const main = document.querySelector<HTMLElement>('.main-content');
  if (!main) return false;
  const activeCat = main.querySelector<HTMLElement>('.cat-item.active[data-focusable="true"]');
  if (isVisibleFocusable(activeCat, main)) {
    focusAndReveal(activeCat);
    return true;
  }
  const first = main.querySelector<HTMLElement>('[data-focusable="true"]:not([disabled])');
  if (isVisibleFocusable(first, main)) {
    focusAndReveal(first);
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
  const started = performance.now();
  const moved = navigate(direction);
  if (performance.now() - started > 32) logTv('slow-navigation', started);
  return moved;
}

function navigate(direction: 'UP' | 'DOWN' | 'LEFT' | 'RIGHT'): boolean {
  const root = getActiveScopeRoot();
  const active = document.activeElement as HTMLElement | null;

  // Recover lost focus smartly (e.g. after closing a modal/player) — NEVER jump blindly to sidebar top!
  if (!isVisibleFocusable(active, root)) {
    if (root === document.body) {
      if (isVisibleFocusable(lastMainFocus, root)) {
        focusAndReveal(lastMainFocus);
        return true;
      }
      if (focusMainContent()) return true;
      const activeNav = document.querySelector<HTMLElement>('.sidebar .nav-btn.active[data-focusable="true"]');
      if (isVisibleFocusable(activeNav, root)) {
        focusAndReveal(activeNav);
        return true;
      }
    }
    const candidates = getFocusableCandidates(root);
    if (candidates.length === 0) return false;
    focusAndReveal(candidates[0].el);
    return true;
  }

  // Home rails are single lines. Avoid reading layout for the current
  // tile or comparing every button when the next card is already known.
  if ((direction === 'LEFT' || direction === 'RIGHT') && active.closest('.home-rails .rail-row')) {
    verticalOrigin = null;
    const tile = active.closest('.top10-item') || active;
    const sibling = direction === 'LEFT' ? tile.previousElementSibling : tile.nextElementSibling;
    const target = sibling?.matches('.top10-item') ? sibling.querySelector('.poster-card') : sibling;
    if (target instanceof HTMLElement && target.matches('[data-focusable="true"]:not([disabled])')) {
      focusAndReveal(target, true);
      return true;
    }
    if (direction === 'RIGHT') return false;
  }

  const cur = active.getBoundingClientRect();
  const curCy = cur.top + cur.height * 0.5;
  const inSidebar = Boolean(active.closest('.sidebar'));

  // Leaving Sidebar with RIGHT -> restore last focused content item or active category
  if (inSidebar && direction === 'RIGHT') {
    const main = document.querySelector<HTMLElement>('.main-content');
    if (main && isVisibleFocusable(lastMainFocus, main)) {
      focusAndReveal(lastMainFocus);
      return true;
    }
    if (focusMainContent()) return true;
  }

  const horizontal = direction === 'LEFT' || direction === 'RIGHT';
  if (horizontal) verticalOrigin = null;
  const kb = active.closest<HTMLElement>('.tv-kb');
  if (kb && horizontal) {
    const sibling = direction === 'LEFT' ? active.previousElementSibling : active.nextElementSibling;
    if (sibling instanceof HTMLElement && sibling.offsetTop === active.offsetTop) {
      focusAndReveal(sibling);
      return true;
    }
  }
  const row = active.closest<HTMLElement>('.rail-row, .cast-rail, .poster-grid, .episode-grid, .sidebar-nav');
  if (row && horizontal) {
    // Restrict horizontal motion to this row, even with a short final grid
    // row or "Listeden Kaldır" buttons directly underneath the cards.
    const tile = active.parentElement === row ? active : active.parentElement!;
    const sibling = direction === 'LEFT' ? tile.previousElementSibling : tile.nextElementSibling;
    const next = sibling instanceof HTMLElement && sibling.matches('[data-focusable="true"]')
      ? sibling
      : sibling?.querySelector<HTMLElement>(active.matches('.btn') ? '.btn' : '[data-focusable="true"]');
    if (next && isVisibleFocusable(next, row) && tile.offsetTop === (sibling as HTMLElement).offsetTop) {
      focusAndReveal(next, true);
      return true;
    }
    if (direction === 'RIGHT' || root !== document.body || inSidebar) return false;
    const keyboard = row.closest('.search-tv-layout')?.querySelector<HTMLElement>('.tv-kb');
    if (keyboard) {
      const lastKey = keyboard.querySelector<HTMLElement>('.tv-kb-key[data-last-key]');
      const target = lastKey || keyboard.querySelector<HTMLElement>('.tv-kb-key');
      if (target) {
        focusAndReveal(target);
        return true;
      }
    }
    const panel = row.closest('.catalog-layout')?.querySelector<HTMLElement>('.panel-box');
    const left = panel ? pickCategoryInPanel(panel, curCy) :
      document.querySelector<HTMLElement>('.sidebar .nav-btn.active');
    if (!left) return false;
    focusAndReveal(left);
    return true;
  }

  const library = active.closest<HTMLElement>('.library-page');
  const grid = active.closest<HTMLElement>('.catalog-layout .poster-grid');
  const verticalArea = library || grid;
  if (verticalArea && !horizontal) {
    // Prefer the next physical row before comparing columns. A sparse
    // Favorites row must never be skipped on the way to or from History.
    const sign = direction === 'DOWN' ? 1 : -1;
    const rows = getFocusableCandidates(verticalArea).filter(c => (c.cy - curCy) * sign > 8);
    if (!rows.length && library) return false;
    if (rows.length) {
      const distance = rows.reduce((d, c) => Math.min(d, Math.abs(c.cy - curCy)), Infinity);
      const nearest = rows.filter(c => Math.abs(c.cy - curCy) < distance + 8);
      // Preserve the original column through short rows when reversing direction.
      const x = verticalOrigin?.last === active ? verticalOrigin.x : cur.left + cur.width / 2;
      const target = nearest.reduce((best, c) => Math.abs(c.cx - x) < Math.abs(best.cx - x) ? c : best).el;
      verticalOrigin = { last: target, x };
      focusAndReveal(target, true);
      return true;
    }
  }

  // Walk simple lists without measuring the whole catalog on every repeat.
  if (!horizontal && active.matches('.cat-item, .channel-row, .nav-btn, .track-option')) {
    const sibling = direction === 'DOWN' ? active.nextElementSibling : active.previousElementSibling;
    if (sibling instanceof HTMLElement && isVisibleFocusable(sibling, root)) {
      focusAndReveal(sibling);
      return true;
    }
    if (inSidebar) return false;
  }

  if (direction === 'LEFT' && root === document.body) {
    // Moving LEFT from Live TV channel list -> land on Live TV Categories column first
    const liveLayout = active.closest<HTMLElement>('.live-layout');
    if (liveLayout && active.classList.contains('channel-row')) {
      const firstCol = liveLayout.querySelector<HTMLElement>('.panel-box');
      if (firstCol && !firstCol.contains(active)) {
        const targetCat = pickCategoryInPanel(firstCol, curCy);
        if (targetCat) {
          focusAndReveal(targetCat);
          return true;
        }
      }
    }
  }

  if (direction === 'RIGHT' && active.matches('.cat-item')) {
    const layout = active.closest<HTMLElement>('.catalog-layout, .live-layout');
    if (layout && isVisibleFocusable(lastGridCard, layout)) {
      focusAndReveal(lastGridCard, true);
      return true;
    }
    const first = layout?.querySelector<HTMLElement>('.channel-row.selected') ||
      layout?.querySelector<HTMLElement>('.poster-grid .poster-card, .channel-row');
    if (first) {
      focusAndReveal(first, true);
      return true;
    }
  }
  const waitingForResults = kb && active.closest('.search-tv-layout')?.querySelector('[aria-busy="true"]');
  const scope = kb && (!horizontal || waitingForResults) ? active.closest<HTMLElement>('.search-kb-col') || root : root;
  const candidates = getFocusableCandidates(scope).filter(c =>
    horizontal || !!c.el.closest('.sidebar') === inSidebar);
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
    focusAndReveal(best, true);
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
        if (target.matches('.search-kb-col .tv-kb-key')) {
          target.closest('.tv-kb')?.querySelector('[data-last-key]')?.removeAttribute('data-last-key');
          target.setAttribute('data-last-key', '');
        }
        lastMainFocus = target;
        if (target.matches('.catalog-layout .poster-card')) lastGridCard = target;
      }
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  useEffect(() => {
    if (disabled) return;

    const handler = (e: KeyboardEvent) => {
      // Synthetic keys sent directly to window can reach this handler before
      // the trailer's capturing listener. Let the dialog handle them alone.
      if (e.target === window && document.querySelector('[data-focus-scope="trailer"]')) return;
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
        if (e.repeat) return;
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
