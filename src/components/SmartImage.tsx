import React, { useEffect, useState } from 'react';
import {
  isTizenRuntime,
  normalizeImageUrl,
  resolveNetworkUrl,
  shouldPreferProxyForImage,
} from '../services/urlParser';

interface SmartImageProps {
  src?: string;
  alt: string;
  variant?: 'poster' | 'backdrop' | 'logo';
  className?: string;
  style?: React.CSSProperties;
  fallback?: React.ReactNode;
}

/**
 * Resilient TV/Web Poster & Logo loader:
 * 1) Optimizes TMDB URLs (original -> w342) and fixes broken/relative URLs.
 * 2) Sends no-referrer so IPTV/TMDB hotlink filters never block localhost or TV file:// origin.
 * 3) Automatically proxies self-signed/HTTP IPTV image hosts on PC dev mode AND retries through
 *    the local proxy if a direct load fails before gracefully rendering the fallback title card.
 */
export const SmartImage: React.FC<SmartImageProps> = ({
  src,
  alt,
  variant = 'poster',
  className,
  style,
  fallback,
}) => {
  const normalized = normalizeImageUrl(src, undefined, variant);
  const preferProxy = shouldPreferProxyForImage(normalized);

  const [attempt, setAttempt] = useState<'initial' | 'proxy' | 'failed'>(
    normalized ? (preferProxy ? 'proxy' : 'initial') : 'failed'
  );

  useEffect(() => {
    if (!normalized) {
      setAttempt('failed');
    } else {
      setAttempt(preferProxy ? 'proxy' : 'initial');
    }
  }, [normalized, preferProxy]);

  if (!normalized || attempt === 'failed') {
    if (fallback !== undefined) return <>{fallback}</>;
    return <div className="poster-fallback">{alt}</div>;
  }

  const resolvedSrc =
    attempt === 'proxy' ? resolveNetworkUrl(normalized, true) : normalized;

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      className={className}
      style={style}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => {
        // In PC dev mode, if a direct CDN/IPTV image failed (SSL, CORS, Referer), retry via local proxy once!
        if (attempt === 'initial' && !isTizenRuntime() && import.meta.env.DEV) {
          setAttempt('proxy');
        } else {
          setAttempt('failed');
        }
      }}
    />
  );
};
