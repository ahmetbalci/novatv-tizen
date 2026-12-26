import type { Trailer } from '../services/trailer';
export type AccountType = 'xtream' | 'm3u' | 'demo';

export interface IptvAccount {
  id: string;
  name: string;
  type: AccountType;
  serverUrl?: string;
  username?: string;
  password?: string;
  m3uUrl?: string;
  preferredLiveFormat: 'ts' | 'm3u8';
  isLocalConfig?: boolean;
  createdAt: number;
}

export interface XtreamAuthInfo {
  status: string;
  expDate?: string;
  activeCons?: string;
  maxConnections?: string;
  serverProtocol?: string;
  serverUrl?: string;
  timezone?: string;
}

export interface Category {
  id: string;
  name: string;
  parentId?: number;
}

export interface LiveChannel {
  id: string;
  num: number;
  name: string;
  streamIcon: string;
  categoryId: string;
  categoryName?: string;
  epgChannelId?: string;
  streamUrl?: string;
  fallbackUrl?: string;
}

export interface VodMovie {
  id: string;
  name: string;
  streamIcon: string;
  backdrop?: string;
  categoryId: string;
  categoryName?: string;
  containerExtension: string;
  rating?: string;
  ratingNum?: number;
  releaseDate?: string;
  year?: string;
  plot?: string;
  cast?: string;
  director?: string;
  genre?: string;
  duration?: string;
  added?: string;
  addedTimestamp?: number;
  tmdbId?: string;
  trailer?: Trailer;
  streamUrl?: string;
}

export interface SeriesItem {
  id: string;
  name: string;
  cover: string;
  backdrop?: string;
  categoryId: string;
  categoryName?: string;
  rating?: string;
  ratingNum?: number;
  releaseDate?: string;
  year?: string;
  plot?: string;
  cast?: string;
  director?: string;
  genre?: string;
  lastModified?: string;
  addedTimestamp?: number;
  tmdbId?: string;
  trailer?: Trailer;
}

export interface SeriesEpisode {
  id: string;
  episodeNum: number;
  seasonNum: number;
  title: string;
  containerExtension: string;
  plot?: string;
  duration?: string;
  durationSecs?: number;
  cover?: string;
  rating?: string;
  streamUrl?: string;
}

export interface SeriesDetail {
  info: SeriesItem;
  seasons: number[];
  episodes: Record<number, SeriesEpisode[]>;
}

export interface EpgEntry {
  id: string;
  title: string;
  description: string;
  start: string;
  end: string;
  startTimestamp: number;
  stopTimestamp: number;
}

export type MediaKind = 'live' | 'movie' | 'series';

export interface ExternalSubtitle {
  id: string;
  label: string;
  language: string;
  url: string;
}

export interface PlayableItem {
  key: string;
  id: string;
  kind: MediaKind;
  title: string;
  subtitle?: string;
  poster?: string;
  backdrop?: string;
  url: string;
  fallbackUrl?: string;
  categoryId?: string;
  seriesId?: string;
  seasonNum?: number;
  episodeNum?: number;
  resumePosition?: number;
  duration?: number;
  externalSubtitles?: ExternalSubtitle[];
  nextEpisode?: PlayableItem;
}

export interface WatchProgress {
  key: string;
  item: PlayableItem;
  position: number;
  duration: number;
  updatedAt: number;
  completed: boolean;
}

export interface FavoriteItem {
  key: string;
  kind: MediaKind;
  id: string;
  title: string;
  poster: string;
  backdrop?: string;
  rating?: string;
  year?: string;
  categoryId?: string;
  addedAt: number;
  live?: LiveChannel;
  movie?: VodMovie;
  series?: SeriesItem;
}

export interface SubtitleStyle {
  fontSize: 'small' | 'medium' | 'large' | 'xlarge';
  color: '#ffffff' | '#ffe066' | '#74f0ed';
  bgOpacity: 0 | 0.45 | 0.75 | 0.92;
  bottomOffset: number;
  syncOffsetMs: number;
}

export interface PlayerSettings {
  liveFormat: 'auto' | 'ts' | 'm3u8';
  aspectRatio: 'contain' | 'cover' | 'stretch';
  preferredAudioLang: 'tr' | 'en' | 'orig';
  preferredSubtitleLang: 'tr' | 'en' | 'off';
  lowLatencyLive: boolean;
  useDevProxy: boolean;
}

export interface CatalogBundle {
  liveCategories: Category[];
  liveChannels: LiveChannel[];
  vodCategories: Category[];
  vodMovies: VodMovie[];
  seriesCategories: Category[];
  seriesList: SeriesItem[];
  authInfo?: XtreamAuthInfo;
  sourceMode: 'xtream' | 'm3u' | 'demo';
}

export type NavSection =
  | 'home'
  | 'live'
  | 'movies'
  | 'series'
  | 'favorites'
  | 'search'
  | 'accounts';
