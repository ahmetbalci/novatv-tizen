import { resolveNetworkUrl } from '../services/urlParser';

export type TmdbSize = 'w300' | 'w342' | 'w500' | 'w1280';

const failedUrls = new Set<string>();
const proxiedUrls = new Set<string>();

/** Returns a loadable absolute URL, or '' for the junk providers send ("", "null", "N/A", bare paths). */
export function cleanImageUrl(raw: string | null | undefined, size: TmdbSize): string {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (/^data:image\//i.test(value)) return value;
  // The packaged TV app runs from local files, where a protocol-relative URL has no usable scheme
  if (value.startsWith('//')) value = `http:${value}`;
  if (!/^https?:\/\//i.test(value)) return '';
  try {
    const url = new URL(value);
    if (url.hostname === 'image.tmdb.org') {
      url.pathname = url.pathname.replace(/^\/t\/p\/[^/]+\//, `/t/p/${size}/`);
    }
    return url.href;
  } catch {
    return '';
  }
}

/** First candidate that is valid and has not already failed in this session. */
export function pickImageUrl(size: TmdbSize, ...candidates: (string | null | undefined)[]): string {
  for (const candidate of candidates) {
    const url = cleanImageUrl(candidate, size);
    if (url && !failedUrls.has(url)) return url;
  }
  return '';
}

export function backgroundImage(...candidates: (string | null | undefined)[]): string | undefined {
  const url = pickImageUrl('w1280', ...candidates);
  return url ? `url("${url.replace(/"/g, '%22')}")` : undefined;
}

export function markImageFailed(url: string): void {
  // A dropped connection says nothing about the URL itself
  if (navigator.onLine) failedUrls.add(url);
}

/** Dev proxy address of the image, or '' where the proxy does not apply (TV and production builds). */
export function proxiedImageUrl(url: string): string {
  const proxied = resolveNetworkUrl(url);
  return proxied === url ? '' : proxied;
}

export function needsProxy(url: string): boolean {
  return proxiedUrls.has(url);
}

export function markImageProxied(url: string): void {
  proxiedUrls.add(url);
}
