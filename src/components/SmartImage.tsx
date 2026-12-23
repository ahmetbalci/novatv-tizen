import React, { useEffect, useState } from 'react';
import {
  markImageFailed,
  markImageProxied,
  needsProxy,
  pickImageUrl,
  proxiedImageUrl,
  type TmdbSize,
} from './imageUrl';

const RETRY_DELAY_MS = 2000;

interface SmartImageProps {
  src?: string | null;
  /** Tried when src is missing or dead */
  altSrc?: string | null;
  title: string;
  alt?: string;
  size?: TmdbSize;
  /** Channel logos: show the whole image instead of filling the card */
  contain?: boolean;
  className?: string;
  style?: React.CSSProperties;
  /** Replaces the default title placeholder */
  fallback?: React.ReactNode;
}

interface LoaderProps {
  url: string;
  alt: string;
  className: string;
  style?: React.CSSProperties;
  onFail: () => void;
}

type Attempt = 'direct' | 'proxy' | 'waiting' | 'retry';

const ImageLoader: React.FC<LoaderProps> = ({ url, alt, className, style, onFail }) => {
  const [attempt, setAttempt] = useState<Attempt>(() => (needsProxy(url) ? 'proxy' : 'direct'));

  useEffect(() => {
    if (attempt !== 'waiting') return;
    const timer = setTimeout(() => setAttempt('retry'), RETRY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [attempt]);

  const handleError = () => {
    if (attempt === 'direct') setAttempt(proxiedImageUrl(url) ? 'proxy' : 'waiting');
    else if (attempt !== 'waiting') onFail();
  };

  return (
    <img
      // A new element is needed to request the same address again
      key={attempt === 'waiting' ? 'direct' : attempt}
      // loading and referrerPolicy must be set before src to affect the request
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      src={attempt === 'proxy' ? proxiedImageUrl(url) : url}
      alt={alt}
      className={className}
      style={style}
      onLoad={(e) => {
        // Written to the DOM directly so a full grid does not re-render once per image
        e.currentTarget.dataset.loaded = 'true';
        if (attempt === 'proxy') markImageProxied(url);
      }}
      onError={handleError}
    />
  );
};

const SmartImageBase: React.FC<SmartImageProps> = ({
  src,
  altSrc,
  title,
  alt = title,
  size = 'w342',
  contain = false,
  className = '',
  style,
  fallback,
}) => {
  const [failedUrl, setFailedUrl] = useState('');
  const url = pickImageUrl(size, src, altSrc);

  if (!url || url === failedUrl) {
    if (fallback !== undefined) return <>{fallback}</>;
    return (
      <div className={`poster-fallback ${className}`} style={style}>
        {title}
      </div>
    );
  }

  return (
    <ImageLoader
      key={url}
      url={url}
      alt={alt}
      className={`smart-image ${contain ? 'smart-image-contain' : ''} ${className}`}
      style={style}
      onFail={() => {
        markImageFailed(url);
        setFailedUrl(url);
      }}
    />
  );
};

export const SmartImage = React.memo(SmartImageBase);
