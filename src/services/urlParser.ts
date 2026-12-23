import type { IptvAccount } from '../types/iptv';

declare global {
  interface Window {
    tizen?: unknown;
    webapis?: {
      avplay?: Record<string, (...args: unknown[]) => unknown>;
    };
  }
}

export function isTizenRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.tizen || window.webapis?.avplay || /Tizen/i.test(navigator.userAgent));
}

export function normalizeServerUrl(raw: string): string {
  let clean = raw.trim();
  if (!/^https?:\/\//i.test(clean)) {
    clean = `http://${clean}`;
  }
  return clean.replace(/\/+$/, '');
}

/**
 * Parses either:
 * 1) Xtream M3U Plus URL:
 *    https://vip.realxiptv.xyz:8080/get.php?username=XXX&password=YYY&type=m3u_plus&output=ts
 * 2) Direct Xtream API URL:
 *    https://vip.realxiptv.xyz:8080/player_api.php?username=XXX&password=YYY
 * 3) Generic M3U playlist URL:
 *    https://example.com/playlist.m3u
 */
export function parseIptvInput(rawUrl: string, label?: string): Omit<IptvAccount, 'id' | 'createdAt'> {
  const trimmed = rawUrl.trim();
  try {
    const u = new URL(trimmed);
    const username = u.searchParams.get('username') || u.searchParams.get('user');
    const password = u.searchParams.get('password') || u.searchParams.get('pass');
    const output = (u.searchParams.get('output') || 'ts').toLowerCase();
    const isXtreamPath =
      u.pathname.toLowerCase().includes('get.php') ||
      u.pathname.toLowerCase().includes('player_api.php') ||
      u.pathname.toLowerCase().includes('xmltv.php');

    if (username && password && isXtreamPath) {
      const serverUrl = `${u.protocol}//${u.host}`;
      const preferredLiveFormat: 'ts' | 'm3u8' = output.includes('m3u8') || output.includes('hls') ? 'm3u8' : 'ts';
      return {
        name: label?.trim() || u.hostname,
        type: 'xtream',
        serverUrl,
        username,
        password,
        m3uUrl: trimmed,
        preferredLiveFormat,
      };
    }

    return {
      name: label?.trim() || u.hostname || 'M3U Listesi',
      type: 'm3u',
      m3uUrl: trimmed,
      preferredLiveFormat: 'm3u8',
    };
  } catch {
    return {
      name: label?.trim() || 'M3U Listesi',
      type: 'm3u',
      m3uUrl: trimmed,
      preferredLiveFormat: 'm3u8',
    };
  }
}

/**
 * Wraps external URLs through Vite's local dev CORS proxy ONLY when running on PC browser in dev mode.
 * On Samsung Tizen TV, direct URLs are always returned for full hardware AVPlay acceleration.
 */
export function resolveNetworkUrl(url: string, useDevProxy = true): string {
  if (!url) return url;
  if (isTizenRuntime()) return url;
  if (!useDevProxy) return url;
  if (!import.meta.env.DEV) return url;
  if (url.startsWith('/') || url.startsWith('blob:') || url.startsWith('data:')) return url;
  return `/__iptv_proxy?url=${encodeURIComponent(url)}`;
}

/**
 * Decodes Base64 strings safely with full UTF-8 support (fixes Turkish characters in Xtream EPG).
 */
export function decodeBase64Utf8(input?: string): string {
  if (!input) return '';
  try {
    const binStr = atob(input.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return input;
  }
}
