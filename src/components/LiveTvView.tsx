import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Heart, Play, Tv } from 'lucide-react';
import type { Category, EpgEntry, IptvAccount, LiveChannel } from '../types/iptv';
import { fetchShortEpg } from '../services/xtreamApi';
import { mapKeyEventToAction } from '../hooks/useRemoteControl';
import { ChannelBadgeFallback, SmartImage } from './SmartImage';
import { TvSearchInput } from './TvKeyboard';

interface LiveTvViewProps {
  account: IptvAccount;
  useDevProxy: boolean;
  categories: Category[];
  channels: LiveChannel[];
  favoriteKeys: Set<string>;
  onPlayChannel: (channel: LiveChannel, list: LiveChannel[]) => void;
  onToggleFavorite: (channel: LiveChannel) => void;
}

const PAGE_SIZE = 40;

const ChannelRowButton = React.memo<{
  ch: LiveChannel;
  selected: boolean;
  fav: boolean;
  onFocusRow: (ch: LiveChannel) => void;
  onClickRow: (ch: LiveChannel, selected: boolean) => void;
  onPlayRow: (ch: LiveChannel) => void;
}>(({ ch, selected, fav, onFocusRow, onClickRow, onPlayRow }) => (
  <button
    type="button"
    data-focusable="true"
    className={`channel-row ${selected ? 'selected' : ''}`}
    onFocus={() => onFocusRow(ch)}
    onClick={() => onClickRow(ch, selected)}
    onDoubleClick={() => onPlayRow(ch)}
  >
    <span className="channel-num">{ch.num}</span>
    <SmartImage
      src={ch.streamIcon}
      alt={ch.name}
      variant="logo"
      className="channel-logo"
      fallback={<ChannelBadgeFallback name={ch.name} />}
    />
    <div style={{ flex: 1, minWidth: 0 }}>
      <div
        style={{
          fontWeight: 700,
          fontSize: 15,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {ch.name}
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        {ch.categoryName || 'Canlı Yayın'}
      </div>
    </div>
    {fav && <Heart size={16} color="#ff2a3c" fill="#ff2a3c" />}
  </button>
));

export const LiveTvView: React.FC<LiveTvViewProps> = ({
  account,
  useDevProxy,
  categories,
  channels,
  favoriteKeys,
  onPlayChannel,
  onToggleFavorite,
}) => {
  const [selectedCat, setSelectedCat] = useState<string>('ALL');
  const [query, setQuery] = useState('');
  const [selectedChannel, setSelectedChannel] = useState<LiveChannel | null>(channels[0] || null);
  const [page, setPage] = useState(1);
  const [epg, setEpg] = useState<EpgEntry[]>([]);
  const [epgLoading, setEpgLoading] = useState(false);
  const listScrollRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return channels.filter((ch) => {
      if (selectedCat === 'FAV') {
        if (!favoriteKeys.has(`live:${ch.id}`)) return false;
      } else if (selectedCat !== 'ALL' && ch.categoryId !== selectedCat) {
        return false;
      }
      if (q && !ch.name.toLowerCase().includes(q) && !String(ch.num).includes(q)) return false;
      return true;
    });
  }, [channels, selectedCat, query, favoriteKeys]);

  useEffect(() => {
    setPage(1);
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
  }, [selectedCat, query]);

  useEffect(() => {
    if (!selectedChannel && filtered.length > 0) {
      setSelectedChannel(filtered[0]);
    }
  }, [filtered, selectedChannel]);

  useEffect(() => {
    if (!selectedChannel) {
      setEpg([]);
      return;
    }
    let cancelled = false;
    setEpgLoading(true);
    const timer = setTimeout(() => {
      fetchShortEpg(account, selectedChannel.id, useDevProxy, 6)
        .then((entries) => {
          if (!cancelled) setEpg(entries);
        })
        .finally(() => {
          if (!cancelled) setEpgLoading(false);
        });
    }, 280);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [account, selectedChannel, useDevProxy]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const visibleChannels = useMemo(
    () => filtered.slice(startIdx, startIdx + PAGE_SIZE),
    [filtered, startIdx]
  );
  const isFav = selectedChannel ? favoriteKeys.has(`live:${selectedChannel.id}`) : false;

  const filteredRef = useRef(filtered);
  filteredRef.current = filtered;

  const goToPage = useCallback(
    (nextPage: number) => {
      const clamped = Math.max(1, Math.min(totalPages, nextPage));
      if (clamped === safePage) return;
      setPage(clamped);
      if (listScrollRef.current) listScrollRef.current.scrollTop = 0;
      requestAnimationFrame(() => {
        const firstRow = listScrollRef.current?.querySelector<HTMLElement>('.channel-row[data-focusable="true"]');
        firstRow?.focus({ preventScroll: true });
      });
    },
    [totalPages, safePage]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[data-focus-scope]')) return;
      const action = mapKeyEventToAction(e);
      if (action === 'CHANNEL_UP') {
        e.preventDefault();
        goToPage(safePage + 1);
      } else if (action === 'CHANNEL_DOWN') {
        e.preventDefault();
        goToPage(safePage - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goToPage, safePage]);

  const handleFocusRow = useCallback((ch: LiveChannel) => {
    setSelectedChannel(ch);
  }, []);

  const handleClickRow = useCallback(
    (ch: LiveChannel, alreadySelected: boolean) => {
      if (alreadySelected) {
        onPlayChannel(ch, filteredRef.current);
      } else {
        setSelectedChannel(ch);
      }
    },
    [onPlayChannel]
  );

  const handlePlayRow = useCallback(
    (ch: LiveChannel) => {
      onPlayChannel(ch, filteredRef.current);
    },
    [onPlayChannel]
  );

  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">
          <Tv size={30} color="#ff2a3c" /> Canlı TV
          <span style={{ fontSize: 15, color: 'var(--text-secondary)', fontWeight: 500 }}>
            ({filtered.length} kanal)
          </span>
        </h1>
        <TvSearchInput
          value={query}
          placeholder="Kanal adı veya numara ara..."
          onChange={setQuery}
        />
      </div>

      <div className="live-layout">
        {/* Column 1: Categories */}
        <div className="panel-box">
          <div className="panel-header">Kategoriler</div>
          <div className="panel-scroll">
            <button
              type="button"
              data-focusable="true"
              className={`cat-item ${selectedCat === 'ALL' ? 'active' : ''}`}
              onClick={() => setSelectedCat('ALL')}
            >
              <span>Tüm Kanallar</span>
              <span>{channels.length}</span>
            </button>
            <button
              type="button"
              data-focusable="true"
              className={`cat-item ${selectedCat === 'FAV' ? 'active' : ''}`}
              onClick={() => setSelectedCat('FAV')}
            >
              <span>★ Favori Kanallar</span>
              <span>{channels.filter((c) => favoriteKeys.has(`live:${c.id}`)).length}</span>
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                data-focusable="true"
                className={`cat-item ${selectedCat === cat.id ? 'active' : ''}`}
                onClick={() => setSelectedCat(cat.id)}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {cat.name}
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Column 2: Channels (Paged for locked 60fps performance) */}
        <div className="panel-box">
          <div className="panel-header">
            <span>
              Kanallar ({filtered.length})
              {totalPages > 1 ? ` • S.${safePage}/${totalPages}` : ''}
            </span>
            {totalPages > 1 ? (
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  data-focusable="true"
                  className="btn btn-ghost btn-sm"
                  disabled={safePage <= 1}
                  style={{ height: 30, padding: '0 10px', opacity: safePage <= 1 ? 0.4 : 1 }}
                  onClick={() => goToPage(safePage - 1)}
                >
                  <ChevronLeft size={14} /> Önceki
                </button>
                <button
                  type="button"
                  data-focusable="true"
                  className="btn btn-ghost btn-sm"
                  disabled={safePage >= totalPages}
                  style={{ height: 30, padding: '0 10px', opacity: safePage >= totalPages ? 0.4 : 1 }}
                  onClick={() => goToPage(safePage + 1)}
                >
                  Sonraki <ChevronRight size={14} />
                </button>
              </div>
            ) : (
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                İzlemek için OK / Çift Tıkla
              </span>
            )}
          </div>
          <div ref={listScrollRef} className="panel-scroll">
            {visibleChannels.map((ch) => (
              <ChannelRowButton
                key={ch.id}
                ch={ch}
                selected={selectedChannel?.id === ch.id}
                fav={favoriteKeys.has(`live:${ch.id}`)}
                onFocusRow={handleFocusRow}
                onClickRow={handleClickRow}
                onPlayRow={handlePlayRow}
              />
            ))}

            {totalPages > 1 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '8px 4px' }}>
                <button
                  type="button"
                  data-focusable="true"
                  className="btn btn-ghost btn-sm"
                  disabled={safePage <= 1}
                  style={{ opacity: safePage <= 1 ? 0.4 : 1 }}
                  onClick={() => goToPage(safePage - 1)}
                >
                  <ChevronLeft size={15} /> Önceki Sayfa
                </button>
                <button
                  type="button"
                  data-focusable="true"
                  className="btn btn-accent btn-sm"
                  disabled={safePage >= totalPages}
                  style={{ opacity: safePage >= totalPages ? 0.4 : 1 }}
                  onClick={() => goToPage(safePage + 1)}
                >
                  Sonraki Sayfa <ChevronRight size={15} />
                </button>
              </div>
            )}

            {filtered.length === 0 && (
              <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-secondary)' }}>
                Bu kategoride kanal bulunamadı.
              </div>
            )}
          </div>
        </div>

        {/* Column 3: Channel Detail & EPG */}
        <div className="panel-box live-preview-col">
          <div className="panel-header">Kanal Bilgisi & Yayın Akışı</div>
          {selectedChannel ? (
            <div className="panel-scroll" style={{ padding: 20, gap: 18 }}>
              <div
                style={{
                  borderRadius: 14,
                  background: 'linear-gradient(145deg, #171a28, #0b0c12)',
                  border: '1px solid var(--border-subtle)',
                  padding: 20,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 12,
                  textAlign: 'center',
                }}
              >
                <SmartImage
                  src={selectedChannel.streamIcon}
                  alt={selectedChannel.name}
                  variant="logo"
                  style={{ maxHeight: 84, maxWidth: 180, objectFit: 'contain' }}
                  fallback={
                    <ChannelBadgeFallback
                      name={selectedChannel.name}
                      style={{ width: 92, height: 60, fontSize: 16, borderRadius: 12 }}
                    />
                  }
                />
                <div style={{ fontSize: 20, fontWeight: 800 }}>{selectedChannel.name}</div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  Kanal #{selectedChannel.num} • {selectedChannel.categoryName || 'Canlı TV'}
                </div>

                <div style={{ display: 'flex', gap: 10, width: '100%', marginTop: 6 }}>
                  <button
                    type="button"
                    data-focusable="true"
                    className="btn btn-accent"
                    style={{ flex: 1 }}
                    onClick={() => onPlayChannel(selectedChannel, filtered)}
                  >
                    <Play size={18} fill="currentColor" /> Tam Ekran İzle
                  </button>
                  <button
                    type="button"
                    data-focusable="true"
                    className="btn btn-ghost"
                    onClick={() => onToggleFavorite(selectedChannel)}
                    title="Favorilere Ekle/Çıkar"
                  >
                    <Heart
                      size={18}
                      color={isFav ? '#ff2a3c' : '#ffffff'}
                      fill={isFav ? '#ff2a3c' : 'none'}
                    />
                  </button>
                </div>
              </div>

              <div>
                <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 10, color: '#d0d5e2' }}>
                  Yayın Akışı (EPG)
                </div>
                {epgLoading ? (
                  <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
                    Yayın akışı yükleniyor...
                  </div>
                ) : epg.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {epg.map((entry, idx) => (
                      <div
                        key={entry.id}
                        style={{
                          padding: 12,
                          borderRadius: 10,
                          background:
                            idx === 0 ? 'rgba(229, 9, 20, 0.14)' : 'rgba(255, 255, 255, 0.03)',
                          border:
                            idx === 0
                              ? '1px solid rgba(229, 9, 20, 0.4)'
                              : '1px solid var(--border-subtle)',
                        }}
                      >
                        <div style={{ fontSize: 13, fontWeight: 700 }}>
                          {idx === 0 ? '● ' : ''}
                          {entry.title}
                        </div>
                        {entry.start && (
                          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
                            {entry.start.slice(11, 16) || entry.start} -{' '}
                            {entry.end.slice(11, 16) || entry.end}
                          </div>
                        )}
                        {entry.description && (
                          <div
                            style={{
                              fontSize: 12,
                              color: 'var(--text-secondary)',
                              marginTop: 5,
                              lineHeight: 1.4,
                            }}
                          >
                            {entry.description}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    Bu kanal için sağlayıcı EPG bilgisi göndermedi.
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div style={{ padding: 24, color: 'var(--text-secondary)' }}>Bir kanal seçin.</div>
          )}
        </div>
      </div>
    </div>
  );
};
