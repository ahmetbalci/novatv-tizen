import { logTv } from './tvDiagnostics';
import type {
  FavoriteItem,
  IptvAccount,
  PlayableItem,
  PlayerSettings,
  SubtitleStyle,
  WatchProgress,
} from '../types/iptv';
import { getLocalDefaultAccounts, isPlaceholderAccount } from '../config/accounts.local';

const KEYS = {
  accounts: 'novatv_accounts_v1',
  activeAccount: 'novatv_active_account_v1',
  progressPrefix: 'novatv_progress_v1_',
  historyPrefix: 'novatv_history_v1_',
  favoritesPrefix: 'novatv_favorites_v1_',
  subtitleStyle: 'novatv_subtitle_style_v1',
  playerSettings: 'novatv_player_settings_v1',
};

function safeRead<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWrite(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    logTv('storage-error');
  }
}

export function loadAccounts(): IptvAccount[] {
  const defaults = getLocalDefaultAccounts();
  const saved = safeRead<IptvAccount[]>(KEYS.accounts, []);
  const byId = new Map<string, IptvAccount>();

  // Local config defaults always stay available (if user edits accounts.local.ts, changes apply immediately)
  for (const def of defaults) {
    byId.set(def.id, def);
  }
  for (const acc of saved) {
    if (acc.id === 'local-realx-default') {
      // If user edited accounts.local.ts with real credentials, prefer the updated file config
      const fromFile = defaults.find((d) => d.id === 'local-realx-default');
      if (fromFile && !isPlaceholderAccount(fromFile)) {
        byId.set(acc.id, fromFile);
        continue;
      }
    }
    byId.set(acc.id, acc);
  }

  return Array.from(byId.values());
}

export function saveAccounts(accounts: IptvAccount[]): void {
  safeWrite(KEYS.accounts, accounts);
}

export function loadActiveAccountId(accounts: IptvAccount[]): string {
  const saved = safeRead<string>(KEYS.activeAccount, '');
  if (saved && accounts.some((a) => a.id === saved)) {
    return saved;
  }
  // If local config has real credentials, auto-select it; otherwise open cleanly in Demo mode first!
  const realLocal = accounts.find((a) => a.id === 'local-realx-default' && !isPlaceholderAccount(a));
  if (realLocal) return realLocal.id;
  const anyUserAcc = accounts.find((a) => !a.isLocalConfig && !isPlaceholderAccount(a));
  if (anyUserAcc) return anyUserAcc.id;
  return accounts.find((a) => a.type === 'demo')?.id || accounts[0]?.id || 'demo-novatv';
}

export function saveActiveAccountId(id: string): void {
  safeWrite(KEYS.activeAccount, id);
}

// Continue Watching (Movies & Series Episodes)
export function loadContinueWatching(accountId: string): WatchProgress[] {
  const list = safeRead<WatchProgress[]>(`${KEYS.progressPrefix}${accountId}`, []);
  return list
    .filter((entry) => !entry.completed && entry.position >= 10)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function loadAllProgressMap(accountId: string): Record<string, WatchProgress> {
  const list = safeRead<WatchProgress[]>(`${KEYS.progressPrefix}${accountId}`, []);
  const map: Record<string, WatchProgress> = {};
  for (const item of list) {
    map[item.key] = item;
  }
  return map;
}

export function saveWatchProgress(
  accountId: string,
  item: PlayableItem,
  position: number,
  duration: number
): WatchProgress[] {
  if (item.kind === 'live' || !duration || duration < 30) {
    return loadContinueWatching(accountId);
  }

  const ratio = position / duration;
  const completed = ratio >= 0.93;
  const key = `${KEYS.progressPrefix}${accountId}`;
  const current = safeRead<WatchProgress[]>(key, []).filter((p) => p.key !== item.key);

  const sanitizedItem: PlayableItem = {
    ...item,
    resumePosition: completed ? 0 : Math.floor(position),
    duration: Math.floor(duration),
    nextEpisode: undefined, // keep storage compact
  };

  current.unshift({
    key: item.key,
    item: sanitizedItem,
    position: Math.floor(position),
    duration: Math.floor(duration),
    updatedAt: Date.now(),
    completed,
  });

  const trimmed = current.slice(0, 60);
  safeWrite(key, trimmed);
  return trimmed.filter((entry) => !entry.completed && entry.position >= 10);
}

export function removeContinueWatching(accountId: string, itemKey: string): WatchProgress[] {
  const key = `${KEYS.progressPrefix}${accountId}`;
  const filtered = safeRead<WatchProgress[]>(key, []).filter((p) => p.key !== itemKey);
  safeWrite(key, filtered);
  return filtered.filter((entry) => !entry.completed && entry.position >= 10);
}

// Watch History (Live TV, Movies, Series)
export function loadWatchHistory(accountId: string): WatchProgress[] {
  return safeRead<WatchProgress[]>(`${KEYS.historyPrefix}${accountId}`, []).sort(
    (a, b) => b.updatedAt - a.updatedAt
  );
}

export function pushWatchHistory(accountId: string, item: PlayableItem): WatchProgress[] {
  const key = `${KEYS.historyPrefix}${accountId}`;
  const current = safeRead<WatchProgress[]>(key, []).filter((h) => h.key !== item.key);
  current.unshift({
    key: item.key,
    item: { ...item, nextEpisode: undefined },
    position: item.resumePosition || 0,
    duration: item.duration || 0,
    updatedAt: Date.now(),
    completed: false,
  });
  const trimmed = current.slice(0, 80);
  safeWrite(key, trimmed);
  return trimmed;
}

// Favorites
export function loadFavorites(accountId: string): FavoriteItem[] {
  return safeRead<FavoriteItem[]>(`${KEYS.favoritesPrefix}${accountId}`, []).sort(
    (a, b) => b.addedAt - a.addedAt
  );
}

export function toggleFavorite(accountId: string, fav: FavoriteItem): FavoriteItem[] {
  const key = `${KEYS.favoritesPrefix}${accountId}`;
  const current = safeRead<FavoriteItem[]>(key, []);
  const exists = current.some((f) => f.key === fav.key);
  const next = exists
    ? current.filter((f) => f.key !== fav.key)
    : [{ ...fav, addedAt: Date.now() }, ...current];
  safeWrite(key, next);
  return next;
}

// Subtitle Style
export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontSize: 'large',
  color: '#ffffff',
  bgOpacity: 0.75,
  bottomOffset: 68,
  syncOffsetMs: 0,
};

export function loadSubtitleStyle(): SubtitleStyle {
  return {
    ...DEFAULT_SUBTITLE_STYLE,
    ...safeRead<Partial<SubtitleStyle>>(KEYS.subtitleStyle, {}),
  };
}

export function saveSubtitleStyle(style: SubtitleStyle): void {
  safeWrite(KEYS.subtitleStyle, style);
}

// Player Settings
export const DEFAULT_PLAYER_SETTINGS: PlayerSettings = {
  liveFormat: 'auto',
  aspectRatio: 'contain',
  preferredAudioLang: 'tr',
  preferredSubtitleLang: 'tr',
  lowLatencyLive: true,
  useDevProxy: true,
};

export function loadPlayerSettings(): PlayerSettings {
  return {
    ...DEFAULT_PLAYER_SETTINGS,
    ...safeRead<Partial<PlayerSettings>>(KEYS.playerSettings, {}),
  };
}

export function savePlayerSettings(settings: PlayerSettings): void {
  safeWrite(KEYS.playerSettings, settings);
}
