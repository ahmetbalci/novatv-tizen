import React from 'react';
import { Clock, Heart, History, Trash2 } from 'lucide-react';
import type {
  FavoriteItem,
  LiveChannel,
  PlayableItem,
  SeriesItem,
  VodMovie,
  WatchProgress,
} from '../types/iptv';

interface FavoritesViewProps {
  continueWatching: WatchProgress[];
  favorites: FavoriteItem[];
  watchHistory: WatchProgress[];
  onPlayItem: (item: PlayableItem) => void;
  onPlayLive: (channel: LiveChannel) => void;
  onOpenMovie: (movie: VodMovie) => void;
  onOpenSeries: (series: SeriesItem) => void;
  onRemoveContinue: (key: string) => void;
}

export const FavoritesView: React.FC<FavoritesViewProps> = ({
  continueWatching,
  favorites,
  watchHistory,
  onPlayItem,
  onPlayLive,
  onOpenMovie,
  onOpenSeries,
  onRemoveContinue,
}) => {
  return (
    <div className="page-container" style={{ display: 'flex', flexDirection: 'column', gap: 36 }}>
      <div className="page-header" style={{ marginBottom: 0 }}>
        <h1 className="page-title">
          <Heart size={30} color="#ff2a3c" fill="#ff2a3c" /> Listem, Devam Et & İzleme Geçmişi
        </h1>
      </div>

      {/* Continue Watching */}
      <section>
        <h2 className="rail-title" style={{ marginBottom: 14 }}>
          <Clock size={20} color="#ff2a3c" /> Kaldığın Yerden Devam Et ({continueWatching.length})
        </h2>
        {continueWatching.length === 0 ? (
          <div className="card-box" style={{ color: 'var(--text-secondary)' }}>
            Henüz yarıda bıraktığın bir film veya dizi bölümü yok. İzlemeye başladığında ilerlemen
            otomatik kaydedilir.
          </div>
        ) : (
          <div className="rail-row">
            {continueWatching.map((entry) => {
              const pct =
                entry.duration > 0
                  ? Math.min(100, Math.max(3, (entry.position / entry.duration) * 100))
                  : 10;
              return (
                <div key={entry.key} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <button
                    type="button"
                    data-focusable="true"
                    className="wide-card"
                    onClick={() =>
                      onPlayItem({ ...entry.item, resumePosition: entry.position })
                    }
                  >
                    <div className="wide-thumb">
                      {entry.item.backdrop || entry.item.poster ? (
                        <img src={entry.item.backdrop || entry.item.poster} alt={entry.item.title} />
                      ) : (
                        <div className="poster-fallback">{entry.item.title}</div>
                      )}
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                    <div className="poster-meta">
                      <div className="poster-title">{entry.item.title}</div>
                      <div className="poster-sub">
                        {entry.item.subtitle || `%${Math.round(pct)} izlendi`}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    data-focusable="true"
                    className="btn btn-ghost btn-sm"
                    onClick={() => onRemoveContinue(entry.key)}
                  >
                    <Trash2 size={14} /> Listeden Kaldır
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Favorites */}
      <section>
        <h2 className="rail-title" style={{ marginBottom: 14 }}>
          <Heart size={20} color="#ff2a3c" /> Favorilerim ({favorites.length})
        </h2>
        {favorites.length === 0 ? (
          <div className="card-box" style={{ color: 'var(--text-secondary)' }}>
            Henüz favori eklemedin. Canlı kanal, film veya dizilerdeki kalp ikonuna basarak buraya
            ekleyebilirsin.
          </div>
        ) : (
          <div className="poster-grid">
            {favorites.map((fav) => (
              <button
                key={fav.key}
                type="button"
                data-focusable="true"
                className="poster-card"
                onClick={() => {
                  if (fav.kind === 'live' && fav.live) onPlayLive(fav.live);
                  else if (fav.kind === 'movie' && fav.movie) onOpenMovie(fav.movie);
                  else if (fav.kind === 'series' && fav.series) onOpenSeries(fav.series);
                }}
              >
                <div className="poster-thumb">
                  {fav.poster ? (
                    <img src={fav.poster} alt={fav.title} loading="lazy" />
                  ) : (
                    <div className="poster-fallback">{fav.title}</div>
                  )}
                  <span className="poster-kind-badge">
                    {fav.kind === 'live' ? 'CANLI' : fav.kind === 'movie' ? 'FİLM' : 'DİZİ'}
                  </span>
                </div>
                <div className="poster-meta">
                  <div className="poster-title">{fav.title}</div>
                  <div className="poster-sub">{fav.year || 'Favori'}</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Watch History */}
      <section>
        <h2 className="rail-title" style={{ marginBottom: 14 }}>
          <History size={20} color="#ff2a3c" /> İzleme Geçmişi ({watchHistory.length})
        </h2>
        {watchHistory.length === 0 ? (
          <div className="card-box" style={{ color: 'var(--text-secondary)' }}>
            Son izlediklerin burada listelenir.
          </div>
        ) : (
          <div className="rail-row">
            {watchHistory.slice(0, 20).map((h) => (
              <button
                key={`history-${h.key}`}
                type="button"
                data-focusable="true"
                className="wide-card"
                onClick={() => onPlayItem(h.item)}
              >
                <div className="wide-thumb">
                  {h.item.backdrop || h.item.poster ? (
                    <img src={h.item.backdrop || h.item.poster} alt={h.item.title} />
                  ) : (
                    <div className="poster-fallback">{h.item.title}</div>
                  )}
                  <span className="poster-kind-badge">
                    {h.item.kind === 'live' ? 'CANLI' : h.item.kind === 'movie' ? 'FİLM' : 'DİZİ'}
                  </span>
                </div>
                <div className="poster-meta">
                  <div className="poster-title">{h.item.title}</div>
                  <div className="poster-sub">{h.item.subtitle || 'Tekrar İzle'}</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
