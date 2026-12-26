import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isTizenRuntime,
  normalizeImageUrl,
  resolveImageProxyUrl,
  shouldPreferProxyForImage,
} from '../services/urlParser';

interface SmartImageProps {
  src?: string;
  secondarySrc?: string;
  /**
   * Optional async recovery function (e.g. fetch get_vod_info / get_series_info)
   * invoked automatically ONLY when the card is in the viewport and initial URLs are empty/broken.
   */
  onRecoverSrc?: () => Promise<string>;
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
  recovered: 0,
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
  if (diagnostics.recentFailures.some((f) => f.url === masked && f.title === title)) return;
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
    recovered: diagnostics.recovered,
    recentFailures: [...diagnostics.recentFailures],
  };
}

export function clearFailedImageCache(): void {
  diagnostics.loaded = 0;
  diagnostics.failed = 0;
  diagnostics.recovered = 0;
  diagnostics.recentFailures.length = 0;
}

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

function buildCandidateList(
  primaryRaw?: string,
  secondaryRaw?: string,
  recoveredRaw?: string,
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

    if (norm.startsWith('http://')) {
      const httpsAlt = norm.replace(/^http:\/\//i, 'https://');
      pushUnique(canProxy ? resolveImageProxyUrl(httpsAlt) : httpsAlt);
    } else if (norm.startsWith('https://') && !norm.includes('image.tmdb.org')) {
      const httpAlt = norm.replace(/^https:\/\//i, 'http://');
      pushUnique(canProxy ? resolveImageProxyUrl(httpAlt) : httpAlt);
    }
  };

  // If a recovered poster from get_vod_info / get_series_info arrived, prioritize it!
  if (recoveredRaw) {
    addForUrl(recoveredRaw);
  }
  addForUrl(primaryRaw);
  if (secondaryRaw && secondaryRaw !== primaryRaw) {
    addForUrl(secondaryRaw);
  }

  return candidates;
}

export const SmartImage: React.FC<SmartImageProps> = React.memo(({
  src,
  secondarySrc,
  onRecoverSrc,
  alt,
  variant = 'poster',
  className,
  style,
  fallback,
}) => {
  const [recoveredSrc, setRecoveredSrc] = useState('');
  const recoverAttempted = useRef(false);
  const [recovering, setRecovering] = useState(false);
  const fallbackRef = useRef<HTMLDivElement | null>(null);
  const recoverRef = useRef(onRecoverSrc);
  recoverRef.current = onRecoverSrc;
  const hasRecover = Boolean(onRecoverSrc);

  const candidates = useMemo(
    () => buildCandidateList(src, secondarySrc, recoveredSrc, variant),
    [src, secondarySrc, recoveredSrc, variant]
  );

  const [idx, setIdx] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setRecoveredSrc('');
    recoverAttempted.current = false;
    setRecovering(false);
    setIdx(0);
    setLoaded(false);
  }, [src, secondarySrc, variant, alt]);

  const exhausted = candidates.length === 0 || idx >= candidates.length;

  // When all initial URLs are empty/failed AND the fallback box enters the viewport,
  // automatically call onRecoverSrc (get_vod_info / get_series_info) to fetch the real poster!
  useEffect(() => {
    if (!exhausted || !hasRecover || recoverAttempted.current) return;
    const node = fallbackRef.current;
    if (!node) return;

    let cancelled = false;
    const triggerRecover = () => {
      const fn = recoverRef.current;
      if (!fn) return;
      if (cancelled || recoverAttempted.current) return;
      recoverAttempted.current = true;
      setRecovering(true);
      fn()
        .then((found) => {
          if (cancelled) return;
          if (found && found !== src) {
            diagnostics.recovered += 1;
            setRecoveredSrc(found);
            setIdx(0);
            setLoaded(false);
          } else {
            recordFailure(alt, src || '', 'Liste ve detay API görseli bulunamadı');
          }
        })
        .catch(() => {
          if (!cancelled) recordFailure(alt, src || '', 'Detay görsel kurtarma hatası');
        })
        .finally(() => {
          if (!cancelled) setRecovering(false);
        });
    };

    if (typeof IntersectionObserver === 'undefined') {
      triggerRecover();
      return () => {
        cancelled = true;
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect();
          triggerRecover();
        }
      },
      { rootMargin: '250px 0px' }
    );

    observer.observe(node);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [exhausted, hasRecover, src, secondarySrc, variant, alt]);

  const handleFail = useCallback(
    (reason: string) => {
      if (idx + 1 < candidates.length) {
        setIdx((prev) => prev + 1);
      } else {
        if (!hasRecover || recoverAttempted.current) {
          recordFailure(alt, recoveredSrc || src || secondarySrc || '', reason);
        }
        setIdx(candidates.length);
      }
    },
    [idx, candidates.length, hasRecover, alt, recoveredSrc, src, secondarySrc]
  );

  if (exhausted) {
    if (fallback !== undefined) {
      return <>{fallback}</>;
    }
    return (
      <div ref={fallbackRef} className={`poster-fallback${recovering ? ' img-loading' : ''}`}>
        {alt}
      </div>
    );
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
});
