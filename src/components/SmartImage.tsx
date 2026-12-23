import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  isTizenRuntime,
  normalizeImageUrl,
  resolveImageProxyUrl,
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

// In-memory cache of permanently failed URLs so scrolling/switching categories never stalls again
const failedUrlCache = new Set<string>();

/**
 * Generates a clean, crisp monogram badge (e.g. "TRT 1", "ATV", "STAR", "BEIN") for Live TV channels
 * whose provider logo URL is empty or dead.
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
    label = words[0].length <= 4 && words[1].length <= 3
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
 * Resilient TV/Web Poster & Logo loader:
 * 1) Tries direct browser load FIRST (no localhost 6-socket bottleneck!) except for non-443 HTTPS IPTV ports.
 * 2) Automatically retries through local dev proxy (?kind=img) if direct load fails (SSL/CORS/Referer).
 * 3) Detects silent 1x1 transparent placeholder images on load and enforces a 5.5s load watchdog so
 *    dead image hosts NEVER leave blank empty squares.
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

  const initialStep = (): 'direct' | 'proxy' | 'failed' => {
    if (!normalized || failedUrlCache.has(normalized)) return 'failed';
    return preferProxy ? 'proxy' : 'direct';
  };

  const [step, setStep] = useState<'direct' | 'proxy' | 'failed'>(initialStep);
  const [loaded, setLoaded] = useState(false);
  const triedBothRef = useRef(false);

  useEffect(() => {
    triedBothRef.current = false;
    setLoaded(false);
    setStep(initialStep());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalized, preferProxy]);

  const advanceOnError = useCallback(() => {
    if (!normalized) {
      setStep('failed');
      return;
    }
    const canProxy = !isTizenRuntime() && import.meta.env.DEV;
    if (!triedBothRef.current && canProxy) {
      triedBothRef.current = true;
      if (step === 'direct') {
        setStep('proxy');
        return;
      }
      if (step === 'proxy') {
        setStep('direct');
        return;
      }
    }
    failedUrlCache.add(normalized);
    setStep('failed');
  }, [normalized, step]);

  // 5.5s watchdog: if an image neither loads nor errors (blackholed host), move on cleanly!
  useEffect(() => {
    if (step === 'failed' || loaded || !normalized) return;
    const timer = setTimeout(() => {
      advanceOnError();
    }, 5500);
    return () => clearTimeout(timer);
  }, [step, loaded, normalized, advanceOnError]);

  if (!normalized || step === 'failed') {
    if (fallback !== undefined) return <>{fallback}</>;
    return <div className="poster-fallback">{alt}</div>;
  }

  const resolvedSrc = step === 'proxy' ? resolveImageProxyUrl(normalized) : normalized;

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      className={`${className || ''}${!loaded ? ' img-loading' : ''}`.trim()}
      style={style}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={(e) => {
        const img = e.currentTarget;
        // Treat 1x1 / 2x2 transparent tracking pixels as missing logos
        if (img.naturalWidth <= 2 || img.naturalHeight <= 2) {
          advanceOnError();
          return;
        }
        setLoaded(true);
      }}
      onError={advanceOnError}
    />
  );
};
