import type { MediaKind } from '../types/iptv';

/** Messages between the TV app and the phone. The phone app (android/) uses the same names. */
export const REMOTE_PORT = 8975;

export type SearchKind = 'all' | MediaKind;

export type RemoteKey = 'UP' | 'DOWN' | 'LEFT' | 'RIGHT' | 'ENTER' | 'BACK';

export interface RemoteResult {
  id: string;
  kind: MediaKind;
  name: string;
  sub: string;
  poster: string;
}

export interface RemoteTrack {
  index: number;
  label: string;
  active: boolean;
}

export interface RemotePlayback {
  key: string;
  kind: MediaKind;
  title: string;
  subtitle: string;
  poster: string;
  status: string;
  position: number;
  duration: number;
  audio: RemoteTrack[];
  subtitles: RemoteTrack[];
  hasNext: boolean;
  error: string;
}

export type PlayerCommand =
  | { op: 'toggle' }
  | { op: 'retry' }
  | { op: 'next' }
  | { op: 'seekBy'; value: number }
  | { op: 'seekTo'; value: number }
  | { op: 'audio'; value: number }
  | { op: 'subtitle'; value: number | null }
  | { op: 'channel'; value: 1 | -1 };

/** Phone to TV, only accepted from a paired phone */
export type AppCommand =
  | { t: 'search'; q: string; kind: SearchKind }
  | { t: 'open'; kind: MediaKind; id: string }
  | { t: 'episode'; seriesId: string; key: string }
  | { t: 'addAccount'; name: string; m3uUrl: string }
  | { t: 'typeText'; text: string }
  | { t: 'stop' };

export type PhoneMessage =
  | AppCommand
  | { t: 'sync' }
  | { t: 'auth'; token: string }
  | { t: 'pair'; code: string }
  | { t: 'pong' }
  | { t: 'key'; k: RemoteKey }
  | ({ t: 'player' } & PlayerCommand);

export type TvMessage =
  | { t: 'hello'; v: 1; tvId: string; name: string }
  | { t: 'auth'; ok: boolean }
  | { t: 'paired'; token: string }
  | { t: 'pairFail'; reason: 'closed' | 'code' }
  | { t: 'ping' }
  | { t: 'state'; ready: boolean; playing: RemotePlayback | null }
  | { t: 'results'; q: string; kind: SearchKind; items: RemoteResult[] }
  | { t: 'accountResult'; ok: boolean; message: string }
  | {
      t: 'episodes';
      seriesId: string;
      name: string;
      seasons: { n: number; episodes: { key: string; n: number; title: string; watched: number }[] }[];
      error?: string;
    };
