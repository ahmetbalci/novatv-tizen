import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  isTizenRuntime,
  normalizeImageUrl,
  resolveImageProxyUrl,
  shouldPreferProxyForImage,
} from '../services/urlParser';

interface SmartImageProps {
  src?: string;
  secondarySrc?: string;
  alt: string;
  variant?: 'poster' | 'backdrop' | 'logo';
  className?: string;
  style?: React.CSSProperties;
  fallback?: React.ReactNode;
}

export interface FailedImageRecord {
  title: string;
  url: string;
  reason: string;
}

const diagnostics = {
  loaded: 0,
  failed: 0,
  recentFailures: [] as FailedImageRecord[],
};

function maskSecrets(url: string): string {
  return url
    .replace(/(username|user)=[^&]+/gi, '$1=***')
    .replace(/(password|pass)=[^&]+/gi, '$1=***');
}

function recordFailure(title: string, url: string, reason: string) {
  diagnostics.failed += 1;
  const masked = maskSecrets(url || '(boş URL)');
  if (diagnostics.recentFailures.some((f) => f.url === masked)) return;
  diagnostics.recentFailures.unshift({
    title: title || 'İsimsiz',
    url: masked,
    reason,
  });
  if (diagnostics.recentFailures.length > 20) {
    diagnostics.recentFailures.length = 20;
  }
}

export function getImageDiagnostics() {
  return {
    loaded: diagnostics.loaded,
    failed: diagnostics.failed,
    recentFailures: [...diagnostics.recentFailures],
  };
}

export function clearFailedImageCache(): void {
  diagnostics.loaded = 0;
  diagnostics.failed = 0;
  diagnostics.recentFailures.length = 0;
}

/**
 * Generates a clean monogram badge (e.g. "TRT 1", "ATV", "STAR", "BEIN") for Live TV channels
 * whose provider logo URL is empty or unreachable.
 */
export function ChannelBadgeFallback({
  name,
  className = 'channel-logo',
  style,
}: {
  name: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const cleaned = name
    .replace(/^[^a-zA-Z0-9çğıöşüÇĞİÖŞÜ]+/, '')
    .replace(/^(TR|UK|US|DE|FR|NL|VIP|FHD|UHD|HD|4K|RAW|HEVC)\s*[:|\-•>►]*\s*/gi, '')
    .replace(/\b(RAW|HEVC|FHD|UHD|HD|4K|H\.265|VIP|SD)\b/gi, '')
    .replace(/[【】\[\]()|♦◆•►]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = cleaned.split(' ').filter(Boolean);
  let label = 'TV';
  if (words.length >= 2) {
    label =
      words[0].length <= 4 && words[1].length <= 3
        ? `${words[0]} ${words[1]}`
        : `${words[0].slice(0, 3)}${words[1].slice(0, 2)}`;
  } else if (words.length === 1) {
    label = words[0].slice(0, 5);
  }
  label = label.toUpperCase();

  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  const hue = Math.abs(hash) % 360;

  return (
    <div
      className={className}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: `linear-gradient(135deg, hsla(${hue}, 55%, 32%, 0.9), hsla(${(hue + 35) % 360}, 45%, 16%, 0.95))`,
        border: `1px solid hsla(${hue}, 60%, 55%, 0.35)`,
        color: '#f5f7ff',
        fontSize: label.length > 5 ? 9 : 11,
        fontWeight: 800,
        letterSpacing: 0.3,
        textAlign: 'center',
        lineHeight: 1.05,
        overflow: 'hidden',
        padding: '2px 4px',
        ...style,
      }}
    >
      {label}
    </div>
  );
}

/**
 * Builds an ordered list of candidate image URLs to try:
 * 1) Primary URL (direct or proxy depending on HTTPS custom port)
 * 2) Alternate mode (proxy if direct failed, or direct if proxy failed)
 * 3) Protocol flip (http <-> https) via proxy/direct if provider mismatched protocol
 * 4) Secondary URL (e.g. backdrop_path when cover is broken)
 */
function buildCandidateList(
  primaryRaw?: string,
  secondaryRaw?: string,
  variant: 'poster' | 'backdrop' | 'logo' = 'poster'
): string[] {
  const candidates: string[] = [];
  const canProxy = !isTizenRuntime() && import.meta.env.DEV;

  const pushUnique = (u: string) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };

  const addForUrl = (raw?: string) => {
    const norm = normalizeImageUrl(raw, undefined, variant);
    if (!norm) return;

    const preferProxy = shouldPreferProxyForImage(norm);
    if (preferProxy && canProxy) {
      pushUnique(resolveImageProxyUrl(norm));
      pushUnique(norm);
    } else {
      pushUnique(norm);
      if (canProxy) pushUnique(resolveImageProxyUrl(norm));
    }

    // Also try original un-resized TMDB or protocol flip if the first attempts fail
    if (norm.startsWith('http://')) {
      const httpsAlt = norm.replace(/^http:\/\//i, 'https://');
      pushUnique(canProxy ? resolveImageProxyUrl(httpsAlt) : httpsAlt);
    } else if (norm.startsWith('https://') && !norm.includes('image.tmdb.org')) {
      const httpAlt = norm.replace(/^https:\/\//i, 'http://');
      pushUnique(canProxy ? resolveImageProxyUrl(httpAlt) : httpAlt);
    }
  };

  addForUrl(primaryRaw);
  if (secondaryRaw && secondaryRaw !== primaryRaw) {
    addForUrl(secondaryRaw);
  }

  return candidates;
}

export const SmartImage: React.FC<SmartImageProps> = ({
  src,
  secondarySrc,
  alt,
  variant = 'poster',
  className,
  style,
  fallback,
}) => {
  const candidates = useMemo(
    () => buildCandidateList(src, secondarySrc, variant),
    [src, secondarySrc, variant]
  );

  const [idx, setIdx] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setIdx(0);
    setLoaded(false);
    if (candidates.length === 0 && alt) {
      recordFailure(alt, src || '', 'Sunucudan görsel URL boş geldi');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, secondarySrc, variant]);

  const handleFail = useCallback(
    (reason: string) => {
      if (idx + 1 < candidates.length) {
        setIdx((prev) => prev + 1);
      } else {
        recordFailure(alt, src || secondarySrc || '', reason);
        setIdx(candidates.length);
      }
    },
    [idx, candidates.length, alt, src, secondarySrc]
  );

  if (candidates.length === 0 || idx >= candidates.length) {
    if (fallback !== undefined) return <>{fallback}</>;
    return <div className="poster-fallback">{alt}</div>;
  }

  const activeUrl = candidates[idx];

  return (
    <img
      src={activeUrl}
      alt={alt}
      className={`${className || ''}${!loaded ? ' img-loading' : ''}`.trim()}
      style={style}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={(e) => {
        const img = e.currentTarget;
        if (img.naturalWidth <= 2 || img.naturalHeight <= 2) {
          handleFail('1x1 boş/şeffaf görsel döndü');
          return;
        }
        diagnostics.loaded += 1;
        setLoaded(true);
      }}
      onError={() => handleFail('Görsel indirilemedi (404 / 403 / erişim hatası)')}
    />
  );
};
