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
 * Normalizes raw poster/logo/backdrop URLs returned by Xtream/M3U providers:
 * - Rejects junk placeholders ("null", "none", "n/a")
 * - Resolves relative paths ("/images/foo.jpg") against the IPTV server base URL
 * - Upgrades http://image.tmdb.org to https://image.tmdb.org
 * - Optimizes TMDB /t/p/original/ -> /t/p/w342/ (poster) or /t/p/w1280/ (backdrop) for 15x faster loading
 */
export function normalizeImageUrl(
  rawUrl?: string,
  serverBaseUrl?: string,
  variant: 'poster' | 'backdrop' | 'logo' = 'poster'
): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let trimmed = rawUrl.trim();
  if (!trimmed) return '';

  const low = trimmed.toLowerCase();
  if (low === 'null' || low === 'none' || low === 'n/a' || low === 'undefined') {
    return '';
  }

  // Unescape JSON-escaped slashes and encode raw spaces in provider filenames
  trimmed = trimmed.replace(/\\\//g, '/').replace(/ /g, '%20');

  // Handle protocol-relative URLs
  if (trimmed.startsWith('//')) {
    trimmed = `https:${trimmed}`;
  } else if (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('data:') && !trimmed.startsWith('blob:')) {
    if (serverBaseUrl) {
      const base = normalizeServerUrl(serverBaseUrl);
      trimmed = trimmed.startsWith('/') ? `${base}${trimmed}` : `${base}/${trimmed}`;
    } else {
      return '';
    }
  }

  // Speed up official TMDB images only (strictly anchored to image.tmdb.org host so mirror URLs are untouched)
  if (/^https?:\/\/image\.tmdb\.org\/t\/p\//i.test(trimmed)) {
    trimmed = trimmed.replace(/^http:\/\//i, 'https://');
    if (variant === 'poster') {
      trimmed = trimmed.replace(/\/t\/p\/(original|w1280|w780)\//i, '/t/p/w342/');
    } else if (variant === 'backdrop') {
      trimmed = trimmed.replace(/\/t\/p\/original\//i, '/t/p/w1280/');
    } else {
      trimmed = trimmed.replace(/\/t\/p\/(original|w1280|w780|w500)\//i, '/t/p/w185/');
    }
  }

  return trimmed;
}

/**
 * Only route images through Vite's local dev proxy upfront if they are HTTPS on a
 * custom non-443 port (where IPTV servers typically have self-signed certs).
 * Standard HTTPS and HTTP images load DIRECTLY in Chrome first (zero localhost 6-socket bottleneck!)
 * and automatically fall back to the proxy only if direct loading fails.
 */
export function shouldPreferProxyForImage(url: string): boolean {
  if (!url || isTizenRuntime() || !import.meta.env.DEV) return false;
  if (url.startsWith('/') || url.startsWith('data:') || url.startsWith('blob:')) return false;
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && u.port && u.port !== '443') {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function resolveImageProxyUrl(url: string): string {
  if (!url || isTizenRuntime() || !import.meta.env.DEV) return url;
  if (url.startsWith('/') || url.startsWith('blob:') || url.startsWith('data:')) return url;
  return `/__iptv_proxy?kind=img&url=${encodeURIComponent(url)}`;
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
