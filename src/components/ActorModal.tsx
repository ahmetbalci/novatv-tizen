import React, { useEffect, useRef, useState } from 'react';
import { Clapperboard, Film, User, X } from 'lucide-react';
import type { CatalogBundle, IptvAccount, SeriesItem, VodMovie } from '../types/iptv';
import {
  fetchActorProfile,
  getActorInitials,
  getCachedActorPortrait,
  matchActorInCatalog,
  type ActorProfile,
  type ActorCatalogMatches,
} from '../services/actorService';
import { getCachedPoster, resolvePosterFromDetail } from '../services/posterEnricher';
import { SmartImage } from './SmartImage';

interface ActorModalProps {
  actorName: string;
  account: IptvAccount;
  useDevProxy: boolean;
  catalog: CatalogBundle;
  onSelectMovie: (movie: VodMovie) => void;
  onSelectSeries: (series: SeriesItem) => void;
  onClose: () => void;
}

export const ActorModal: React.FC<ActorModalProps> = ({
  actorName,
  account,
  useDevProxy,
  catalog,
  onSelectMovie,
  onSelectSeries,
  onClose,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [profile, setProfile] = useState<ActorProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [matching, setMatching] = useState(true);
  const [matches, setMatches] = useState<ActorCatalogMatches>({ movies: [], series: [] });
  const loading = profileLoading || matching;
  const [avatarFailed, setAvatarFailed] = useState(false);

  // Preserve & restore exact triggering actor card focus inside DetailModal when closing
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      const target =
        cardRef.current?.querySelector<HTMLElement>('.poster-card[data-focusable="true"]') ||
        cardRef.current?.querySelector<HTMLElement>('[data-focusable="true"]');
      target?.focus({ preventScroll: true });
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.keyCode === 10009 || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey, true);
      if (prev && prev.isConnected) {
        requestAnimationFrame(() => {
          if (prev.isConnected) prev.focus({ preventScroll: true });
        });
      }
    };
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setProfileLoading(true);
    setAvatarFailed(false);
    fetchActorProfile(actorName)
      .then((res) => {
        if (!cancelled) setProfile(res);
      })
      .catch(() => { if (!cancelled) setProfile(null); })
      .finally(() => {
        if (!cancelled) setProfileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [actorName]);

  useEffect(() => {
    let cancelled = false;
    setMatching(true);
    matchActorInCatalog(actorName, catalog, profile)
      .then((result) => { if (!cancelled) setMatches(result); })
      .catch(() => { if (!cancelled) setMatches({ movies: [], series: [] }); })
      .finally(() => { if (!cancelled) setMatching(false); });
    return () => { cancelled = true; };
  }, [actorName, catalog, profile]);

  // Once results arrive, move focus onto first movie/series card if still on close button
  useEffect(() => {
    if (!loading && (matches.movies.length > 0 || matches.series.length > 0)) {
      const active = document.activeElement as HTMLElement | null;
      if (!active || !cardRef.current?.contains(active) || active.getAttribute('title') === 'Kapat (Geri)') {
        const firstCard = cardRef.current?.querySelector<HTMLElement>('.poster-card[data-focusable="true"]');
        firstCard?.focus({ preventScroll: true });
      }
    }
  }, [loading, matches.movies.length, matches.series.length]);

  const photoUrl = profile?.photoUrl || getCachedActorPortrait(actorName);
  const totalCount = matches.movies.length + matches.series.length;

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 92 }}
      data-focus-scope="actor-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={cardRef} className="modal-card" style={{ maxWidth: 1280 }}>
        <button
          type="button"
          data-focusable="true"
          className="btn btn-ghost"
          style={{
            position: 'absolute',
            top: 22,
            right: 22,
            zIndex: 10,
            width: 48,
            height: 48,
            padding: 0,
            borderRadius: '50%',
            background: 'rgba(0,0,0,0.68)',
          }}
          onClick={onClose}
          title="Kapat (Geri)"
        >
          <X size={22} />
        </button>

        <div className="actor-modal-header">
          <div className="actor-modal-avatar">
            {photoUrl && !avatarFailed ? (
              <img
                src={photoUrl}
                alt={actorName}
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
              />
            ) : (
              getActorInitials(actorName)
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0, paddingRight: 48 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
              <span className="badge badge-accent">
                <User size={14} /> OYUNCU
              </span>
              {!loading && (
                <span className="badge">
                  IPTV Kütüphanende {matches.movies.length} Film • {matches.series.length} Dizi
                </span>
              )}
              {loading && (
                <span className="badge" style={{ color: '#f5c518' }}>
                  IPTV kütüphanesinde yapımlar taranıyor...
                </span>
              )}
            </div>
            <h2 style={{ margin: '0 0 6px', fontSize: 34, fontWeight: 800 }}>{actorName}</h2>
            {profile?.bio && (
              <div style={{ fontSize: 16, color: 'var(--text-secondary)' }}>{profile.bio}</div>
            )}
          </div>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
          {loading && totalCount === 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '28px 0' }}>
              <div className="spinner" />
              <span style={{ fontSize: 17, color: 'var(--text-secondary)' }}>
                {actorName} filmografisi IPTV listenle eşleştiriliyor...
              </span>
            </div>
          )}

          {!loading && totalCount === 0 && (
            <div
              className="card-box"
              style={{ textAlign: 'center', color: 'var(--text-secondary)', fontSize: 17 }}
            >
              IPTV kütüphanende <strong>{actorName}</strong> ile eşleşen başka bir film veya dizi
              bulunamadı.
            </div>
          )}

          {matches.movies.length > 0 && (
            <section>
              <h3
                style={{
                  margin: '0 0 16px',
                  fontSize: 22,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <Film size={21} color="#ff2a3c" /> IPTV&apos;deki Filmleri ({matches.movies.length})
              </h3>
              <div className="poster-grid">
                {matches.movies.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    data-focusable="true"
                    className="poster-card cinematic"
                    onClick={() => onSelectMovie(m)}
                  >
                    <div className="poster-thumb">
                      <SmartImage
                        src={getCachedPoster(account.id, 'movie', m.id) || m.streamIcon}
                        secondarySrc={m.backdrop}
                        onRecoverSrc={() =>
                          resolvePosterFromDetail(account, useDevProxy, 'movie', m)
                        }
                        alt={m.name}
                        variant="poster"
                      />
                      <div className="poster-scrim" />
                      {m.rating && <span className="poster-rating">★ {m.rating}</span>}
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{m.name}</div>
                      <div className="poster-sub">{m.year || m.categoryName || 'Film'}</div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {matches.series.length > 0 && (
            <section>
              <h3
                style={{
                  margin: '0 0 16px',
                  fontSize: 22,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <Clapperboard size={21} color="#ff2a3c" /> IPTV&apos;deki Dizileri ({matches.series.length})
              </h3>
              <div className="poster-grid">
                {matches.series.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    data-focusable="true"
                    className="poster-card cinematic"
                    onClick={() => onSelectSeries(s)}
                  >
                    <div className="poster-thumb">
                      <SmartImage
                        src={getCachedPoster(account.id, 'series', s.id) || s.cover}
                        secondarySrc={s.backdrop}
                        onRecoverSrc={() =>
                          resolvePosterFromDetail(account, useDevProxy, 'series', s)
                        }
                        alt={s.name}
                        variant="poster"
                      />
                      <div className="poster-scrim" />
                      {s.rating && <span className="poster-rating">★ {s.rating}</span>}
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{s.name}</div>
                      <div className="poster-sub">
                        {s.year || s.releaseDate?.slice(0, 4) || s.categoryName || 'Dizi'}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
