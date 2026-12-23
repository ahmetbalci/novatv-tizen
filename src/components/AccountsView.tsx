import React, { useState } from 'react';
import { Check, CloudDownload, Keyboard, Plus, RefreshCw, Server, Settings, Trash2, Tv } from 'lucide-react';
import type {
  IptvAccount,
  PlayerSettings,
  SubtitleStyle,
  XtreamAuthInfo,
} from '../types/iptv';
import { isPlaceholderAccount } from '../config/accounts.local';
import { isTizenRuntime, normalizeServerUrl, parseIptvInput } from '../services/urlParser';
import {
  applyOtaUpdateNow,
  checkForOtaUpdate,
  getActiveOtaState,
  type OtaCheckResult,
} from '../services/otaUpdater';
import { getImageDiagnostics } from './SmartImage';
import { RemotePanel } from './RemotePanel';
import { TvKeyboardModal } from './TvKeyboard';

interface AccountsViewProps {
  accounts: IptvAccount[];
  activeAccountId: string;
  authInfo?: XtreamAuthInfo;
  sourceMode?: 'xtream' | 'm3u' | 'demo';
  isRefreshing: boolean;
  lastSyncedAt: number | null;
  catalogCounts: { live: number; movies: number; series: number };
  playerSettings: PlayerSettings;
  subtitleStyle: SubtitleStyle;
  onSelectAccount: (id: string) => void;
  onAddAccount: (acc: IptvAccount) => void;
  onDeleteAccount: (id: string) => void;
  onRefreshCatalog: () => void;
  onUpdatePlayerSettings: (next: PlayerSettings) => void;
  onUpdateSubtitleStyle: (next: SubtitleStyle) => void;
}

function formatExpDate(exp?: string): string {
  if (!exp) return 'Sınırsız / Belirsiz';
  const num = Number(exp);
  if (!num) return exp;
  return new Date(num * 1000).toLocaleDateString('tr-TR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

export const AccountsView: React.FC<AccountsViewProps> = ({
  accounts,
  activeAccountId,
  authInfo,
  sourceMode,
  isRefreshing,
  lastSyncedAt,
  catalogCounts,
  playerSettings,
  subtitleStyle,
  onSelectAccount,
  onAddAccount,
  onDeleteAccount,
  onRefreshCatalog,
  onUpdatePlayerSettings,
  onUpdateSubtitleStyle,
}) => {
  const [inputMode, setInputMode] = useState<'url' | 'xtream'>('url');
  const [label, setLabel] = useState('RealX IPTV');
  const [m3uUrl, setM3uUrl] = useState(
    'https://vip.realxiptv.xyz:8080/get.php?username=&password=&type=m3u_plus&output=ts'
  );
  const [serverUrl, setServerUrl] = useState('https://vip.realxiptv.xyz:8080');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState('');
  const [m3uKbOpen, setM3uKbOpen] = useState(false);
  const [diagSnapshot, setDiagSnapshot] = useState(() => getImageDiagnostics());
  const [otaChecking, setOtaChecking] = useState(false);
  const [otaResult, setOtaResult] = useState<OtaCheckResult | null>(null);
  const otaState = getActiveOtaState();

  const handleCheckOta = async () => {
    setOtaChecking(true);
    try {
      const res = await checkForOtaUpdate();
      setOtaResult(res);
    } finally {
      setOtaChecking(false);
    }
  };

  const tizen = isTizenRuntime();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    if (inputMode === 'url') {
      if (!m3uUrl.trim()) {
        setFormError('Lütfen M3U veya Xtream linkini girin.');
        return;
      }
      const parsed = parseIptvInput(m3uUrl, label || 'IPTV Hesabım');
      const newAcc: IptvAccount = {
        ...parsed,
        id: `acc-${Date.now()}`,
        createdAt: Date.now(),
      };
      onAddAccount(newAcc);
      return;
    }

    if (!serverUrl.trim() || !username.trim() || !password.trim()) {
      setFormError('Sunucu adresi, kullanıcı adı ve şifre zorunludur.');
      return;
    }

    const cleanServer = normalizeServerUrl(serverUrl);
    const newAcc: IptvAccount = {
      id: `acc-${Date.now()}`,
      name: label.trim() || 'Xtream Hesabım',
      type: 'xtream',
      serverUrl: cleanServer,
      username: username.trim(),
      password: password.trim(),
      m3uUrl: `${cleanServer}/get.php?username=${encodeURIComponent(
        username.trim()
      )}&password=${encodeURIComponent(password.trim())}&type=m3u_plus&output=ts`,
      preferredLiveFormat: 'ts',
      createdAt: Date.now(),
    };
    onAddAccount(newAcc);
  };

  return (
    <div className="page-container" style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
      <div className="page-header" style={{ marginBottom: 0 }}>
        <h1 className="page-title">
          <Settings size={30} color="#ff2a3c" /> Hesaplar & Oynatıcı Ayarları
        </h1>
        <button
          type="button"
          data-focusable="true"
          className="btn btn-accent"
          disabled={isRefreshing}
          onClick={onRefreshCatalog}
        >
          <RefreshCw size={18} className={isRefreshing ? 'spin-icon' : undefined} />
          {isRefreshing ? 'Güncelleniyor...' : 'IPTV Listesini Güncelle'}
        </button>
      </div>

      {/* Live Sync Status Card */}
      <div
        className="card-box"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          padding: '16px 24px',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 15, fontWeight: 700 }}>
            İçerik Senkronizasyonu (Her açılışta IPTV&apos;den otomatik güncel liste çekilir)
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            {isRefreshing
              ? 'IPTV sunucusundan yeni kanallar, filmler ve diziler çekiliyor...'
              : lastSyncedAt
                ? `Son güncelleme: ${new Date(lastSyncedAt).toLocaleTimeString('tr-TR', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })} • ${catalogCounts.live} Canlı Kanal • ${catalogCounts.movies} Film • ${catalogCounts.series} Dizi`
                : 'Henüz senkronize edilmedi'}
          </div>
        </div>
        <button
          type="button"
          data-focusable="true"
          className="btn btn-ghost btn-sm"
          disabled={isRefreshing}
          onClick={onRefreshCatalog}
        >
          <RefreshCw size={15} className={isRefreshing ? 'spin-icon' : undefined} />
          Şimdi Güncelle
        </button>
      </div>

      {/* GitHub OTA App Version & Auto-Update Card */}
      <div
        className="card-box"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          padding: '16px 24px',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
            <CloudDownload size={18} color="#ff2a3c" />
            Uygulama Sürümü & Otomatik Güncelleme (GitHub OTA)
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Kaynak:{' '}
            <strong>
              {otaState.source === 'github-ota'
                ? 'GitHub OTA (Canlı)'
                : otaState.source === 'local-bundle'
                  ? 'TV Yerel Yedek'
                  : 'PC Tarayıcı'}
            </strong>{' '}
            • Sürüm: <strong>v{otaState.version}</strong> ({otaState.commit})
            {otaState.builtAt
              ? ` • ${new Date(otaState.builtAt).toLocaleString('tr-TR')}`
              : ''}
          </div>
          {otaResult && (
            <div
              style={{
                fontSize: 13,
                marginTop: 4,
                color:
                  otaResult.status === 'update-available'
                    ? '#22c55e'
                    : otaResult.status === 'up-to-date'
                      ? '#74f0ed'
                      : '#f5c518',
              }}
            >
              {otaResult.status === 'update-available' && otaResult.remote
                ? `Yeni sürüm hazır! (${otaResult.remote.commit}) — Yeniden başlatarak hemen geçebilirsin.`
                : otaResult.status === 'up-to-date' && otaResult.remote
                  ? `Uygulama en güncel sürümde (${otaResult.remote.commit}).`
                  : otaResult.error || 'Güncelleme kontrol edilemedi.'}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button
            type="button"
            data-focusable="true"
            className="btn btn-ghost btn-sm"
            disabled={otaChecking}
            onClick={() => void handleCheckOta()}
          >
            <CloudDownload size={15} />
            {otaChecking ? 'Kontrol Ediliyor...' : 'Güncelleme Kontrol Et'}
          </button>
          <button
            type="button"
            data-focusable="true"
            className="btn btn-accent btn-sm"
            onClick={applyOtaUpdateNow}
          >
            <RefreshCw size={15} />
            Uygulamayı Güncelle
          </button>
        </div>
      </div>

      <div className="settings-grid">
        {/* Saved Accounts */}
        <div className="card-box">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0, fontSize: 20, display: 'flex', alignItems: 'center', gap: 10 }}>
              <Server size={20} color="#ff2a3c" /> Kayıtlı IPTV Hesapları
            </h2>
            {sourceMode && (
              <span className="badge">
                Mod: {sourceMode === 'xtream' ? 'Xtream API' : sourceMode === 'm3u' ? 'M3U Plus' : 'Demo'}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {accounts.map((acc) => {
              const active = acc.id === activeAccountId;
              const placeholder = isPlaceholderAccount(acc);
              return (
                <div
                  key={acc.id}
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: active ? 'rgba(229, 9, 20, 0.16)' : 'rgba(255,255,255,0.03)',
                    border: active
                      ? '1px solid rgba(229, 9, 20, 0.6)'
                      : '1px solid var(--border-subtle)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 15, display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span>{acc.name}</span>
                      {placeholder && (
                        <span className="badge" style={{ fontSize: 10, background: 'rgba(245,197,24,0.2)', color: '#f5c518' }}>
                          Şifre Girilmedi
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: 'var(--text-secondary)',
                        marginTop: 4,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {acc.type === 'demo'
                        ? 'Yerleşik çoklu ses/altyazı test yayınları'
                        : acc.serverUrl || acc.m3uUrl}
                      {acc.username ? ` • ${acc.username}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                    <button
                      type="button"
                      data-focusable="true"
                      className={`btn btn-sm ${active ? 'btn-primary' : 'btn-ghost'}`}
                      onClick={() => onSelectAccount(acc.id)}
                    >
                      {active ? (
                        <>
                          <Check size={15} /> Aktif
                        </>
                      ) : (
                        'Seç'
                      )}
                    </button>
                    {!acc.isLocalConfig && (
                      <button
                        type="button"
                        data-focusable="true"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onDeleteAccount(acc.id)}
                        title="Hesabı Sil"
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {authInfo && (
            <div
              style={{
                padding: 14,
                borderRadius: 12,
                background: 'rgba(34, 197, 94, 0.08)',
                border: '1px solid rgba(34, 197, 94, 0.28)',
                fontSize: 13,
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 8,
              }}
            >
              <div>
                <span style={{ color: 'var(--text-secondary)' }}>Durum: </span>
                <strong>{authInfo.status}</strong>
              </div>
              <div>
                <span style={{ color: 'var(--text-secondary)' }}>Bitiş: </span>
                <strong>{formatExpDate(authInfo.expDate)}</strong>
              </div>
              <div>
                <span style={{ color: 'var(--text-secondary)' }}>Aktif Bağlantı: </span>
                <strong>
                  {authInfo.activeCons || '0'} / {authInfo.maxConnections || '1'}
                </strong>
              </div>
              <div>
                <span style={{ color: 'var(--text-secondary)' }}>Motor: </span>
                <strong>{tizen ? 'Samsung AVPlay' : 'PC Web Hybrid'}</strong>
              </div>
            </div>
          )}

          <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
            İpucu: TV’ye derlemeden önce bilgilerini kalıcı olarak gömmek için{' '}
            <code style={{ color: '#e2e6f3' }}>src/config/accounts.local.ts</code> dosyasındaki{' '}
            <code style={{ color: '#e2e6f3' }}>DEFAULT_M3U_URL</code> satırını düzenleyebilirsin.
          </div>
        </div>

        {/* Add Account Form */}
        <form className="card-box" onSubmit={handleSubmit}>
          <h2 style={{ margin: 0, fontSize: 20, display: 'flex', alignItems: 'center', gap: 10 }}>
            <Plus size={20} color="#ff2a3c" /> Yeni IPTV Hesabı Ekle
          </h2>

          <div className="chip-row">
            <button
              type="button"
              data-focusable="true"
              className={`chip-btn ${inputMode === 'url' ? 'active' : ''}`}
              onClick={() => setInputMode('url')}
            >
              M3U Linki Yapıştır (Otomatik Xtream Algılar)
            </button>
            <button
              type="button"
              data-focusable="true"
              className={`chip-btn ${inputMode === 'xtream' ? 'active' : ''}`}
              onClick={() => setInputMode('xtream')}
            >
              Xtream Codes Formu
            </button>
          </div>

          <div className="field-group">
            <label className="field-label">Hesap Adı</label>
            <input
              type="text"
              data-focusable="true"
              className="text-input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Örn: Salon S90D IPTV"
            />
          </div>

          {inputMode === 'url' ? (
            <div className="field-group">
              <label className="field-label">M3U Plus URL (get.php veya .m3u)</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  data-focusable="true"
                  className="text-input"
                  value={m3uUrl}
                  onChange={(e) => setM3uUrl(e.target.value)}
                  placeholder="https://vip.realxiptv.xyz:8080/get.php?username=...&password=...&type=m3u_plus&output=ts"
                />
                <button
                  type="button"
                  data-focusable="true"
                  className="btn btn-ghost"
                  style={{ flexShrink: 0, height: 44 }}
                  onClick={() => setM3uKbOpen(true)}
                  title="TV Ekran Klavyesi (URL)"
                >
                  <Keyboard size={18} />
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="field-group">
                <label className="field-label">Sunucu Adresi (Host + Port)</label>
                <input
                  type="text"
                  data-focusable="true"
                  className="text-input"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="https://vip.realxiptv.xyz:8080"
                />
              </div>
              <div className="field-group">
                <label className="field-label">Kullanıcı Adı</label>
                <input
                  type="text"
                  data-focusable="true"
                  className="text-input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label className="field-label">Şifre</label>
                <input
                  type="password"
                  data-focusable="true"
                  className="text-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            </>
          )}

          {formError && <div style={{ color: '#ff5c6c', fontSize: 13 }}>{formError}</div>}

          <button type="submit" data-focusable="true" className="btn btn-accent">
            <Plus size={18} /> Kaydet ve Bağlan
          </button>
        </form>

        {/* Playback & Performance Preferences */}
        <div className="card-box">
          <h2 style={{ margin: 0, fontSize: 20, display: 'flex', alignItems: 'center', gap: 10 }}>
            <Tv size={20} color="#ff2a3c" /> Yayın, Dublaj & Performans Ayarları
          </h2>

          <div className="field-group">
            <span className="field-label">Canlı TV Akış Formatı</span>
            <div className="chip-row">
              {(
                [
                  ['auto', 'Otomatik (TV: TS / PC: HLS)'],
                  ['ts', 'MPEG-TS (.ts) — En Düşük Gecikme'],
                  ['m3u8', 'HLS (.m3u8) — Adaptif'],
                ] as const
              ).map(([val, text]) => (
                <button
                  key={val}
                  type="button"
                  data-focusable="true"
                  className={`chip-btn ${playerSettings.liveFormat === val ? 'active' : ''}`}
                  onClick={() => onUpdatePlayerSettings({ ...playerSettings, liveFormat: val })}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          <div className="field-group">
            <span className="field-label">Varsayılan Ses / Dublaj Dili</span>
            <div className="chip-row">
              {(
                [
                  ['tr', 'Türkçe Dublaj'],
                  ['en', 'İngilizce'],
                  ['orig', 'Orijinal / Varsayılan'],
                ] as const
              ).map(([val, text]) => (
                <button
                  key={val}
                  type="button"
                  data-focusable="true"
                  className={`chip-btn ${playerSettings.preferredAudioLang === val ? 'active' : ''}`}
                  onClick={() =>
                    onUpdatePlayerSettings({ ...playerSettings, preferredAudioLang: val })
                  }
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          <div className="field-group">
            <span className="field-label">Varsayılan Altyazı Tercihi</span>
            <div className="chip-row">
              {(
                [
                  ['tr', 'Türkçe Altyazı'],
                  ['en', 'İngilizce'],
                  ['off', 'Kapalı'],
                ] as const
              ).map(([val, text]) => (
                <button
                  key={val}
                  type="button"
                  data-focusable="true"
                  className={`chip-btn ${playerSettings.preferredSubtitleLang === val ? 'active' : ''}`}
                  onClick={() =>
                    onUpdatePlayerSettings({ ...playerSettings, preferredSubtitleLang: val })
                  }
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          <div className="field-group">
            <span className="field-label">Düşük Gecikmeli Canlı TV Tamponu</span>
            <div className="chip-row">
              <button
                type="button"
                data-focusable="true"
                className={`chip-btn ${playerSettings.lowLatencyLive ? 'active' : ''}`}
                onClick={() => onUpdatePlayerSettings({ ...playerSettings, lowLatencyLive: true })}
              >
                Açık (Hızlı Kanal Geçişi)
              </button>
              <button
                type="button"
                data-focusable="true"
                className={`chip-btn ${!playerSettings.lowLatencyLive ? 'active' : ''}`}
                onClick={() => onUpdatePlayerSettings({ ...playerSettings, lowLatencyLive: false })}
              >
                Dengeli (Yüksek Tampon)
              </button>
            </div>
          </div>

          {!tizen && (
            <div className="field-group">
              <span className="field-label">PC Tarayıcı CORS Proxy (Sadece Geliştirme Modu)</span>
              <div className="chip-row">
                <button
                  type="button"
                  data-focusable="true"
                  className={`chip-btn ${playerSettings.useDevProxy ? 'active' : ''}`}
                  onClick={() => onUpdatePlayerSettings({ ...playerSettings, useDevProxy: true })}
                >
                  Açık (Önerilen)
                </button>
                <button
                  type="button"
                  data-focusable="true"
                  className={`chip-btn ${!playerSettings.useDevProxy ? 'active' : ''}`}
                  onClick={() => onUpdatePlayerSettings({ ...playerSettings, useDevProxy: false })}
                >
                  Kapalı (Doğrudan)
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Subtitle Styling */}
        <div className="card-box">
          <h2 style={{ margin: 0, fontSize: 20 }}>Altyazı Görünümü (4K OLED)</h2>

          <div className="field-group">
            <span className="field-label">Yazı Boyutu</span>
            <div className="chip-row">
              {(
                [
                  ['small', 'Küçük'],
                  ['medium', 'Orta'],
                  ['large', 'Büyük'],
                  ['xlarge', 'Çok Büyük'],
                ] as const
              ).map(([val, text]) => (
                <button
                  key={val}
                  type="button"
                  data-focusable="true"
                  className={`chip-btn ${subtitleStyle.fontSize === val ? 'active' : ''}`}
                  onClick={() => onUpdateSubtitleStyle({ ...subtitleStyle, fontSize: val })}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          <div className="field-group">
            <span className="field-label">Altyazı Rengi</span>
            <div className="chip-row">
              {(
                [
                  ['#ffffff', 'Beyaz'],
                  ['#ffe066', 'Sinema Sarısı'],
                  ['#74f0ed', 'Açık Turkuaz'],
                ] as const
              ).map(([val, text]) => (
                <button
                  key={val}
                  type="button"
                  data-focusable="true"
                  className={`chip-btn ${subtitleStyle.color === val ? 'active' : ''}`}
                  onClick={() => onUpdateSubtitleStyle({ ...subtitleStyle, color: val })}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          <div className="field-group">
            <span className="field-label">Arka Plan Kutusu</span>
            <div className="chip-row">
              {(
                [
                  [0, 'Şeffaf'],
                  [0.45, 'Hafif'],
                  [0.75, 'Sinema'],
                  [0.92, 'Koyu'],
                ] as const
              ).map(([val, text]) => (
                <button
                  key={val}
                  type="button"
                  data-focusable="true"
                  className={`chip-btn ${subtitleStyle.bgOpacity === val ? 'active' : ''}`}
                  onClick={() => onUpdateSubtitleStyle({ ...subtitleStyle, bgOpacity: val })}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          {/* Live Subtitle Preview */}
          <div
            style={{
              marginTop: 8,
              padding: 24,
              borderRadius: 12,
              background: 'linear-gradient(135deg, #1b2234, #090a0f)',
              textAlign: 'center',
            }}
          >
            <span
              className="subtitle-pill"
              style={{
                color: subtitleStyle.color,
                background: `rgba(0, 0, 0, ${subtitleStyle.bgOpacity})`,
                fontSize:
                  subtitleStyle.fontSize === 'small'
                    ? 18
                    : subtitleStyle.fontSize === 'medium'
                      ? 22
                      : subtitleStyle.fontSize === 'large'
                        ? 28
                        : 34,
              }}
            >
              Örnek Türkçe Altyazı — Şğüıöç 4K OLED
            </span>
          </div>
        </div>

        {/* Android Phone Remote Control Pairing Panel */}
        <RemotePanel />
      </div>

      {m3uKbOpen && (
        <TvKeyboardModal
          title="M3U / Xtream Linki Gir"
          value={m3uUrl}
          placeholder="https://..."
          urlMode
          onChange={setM3uUrl}
          onClose={() => setM3uKbOpen(false)}
        />
      )}

      {/* Image Diagnostics Panel */}
      <div className="card-box">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18 }}>Görsel Yükleme Tanısı</h2>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
              Yüklenen: <strong>{diagSnapshot.loaded}</strong> • Detaydan Kurtarılan:{' '}
              <strong style={{ color: '#22c55e' }}>{diagSnapshot.recovered}</strong> • Hatalı / Eksik:{' '}
              <strong>{diagSnapshot.failed}</strong>
            </div>
          </div>
          <button
            type="button"
            data-focusable="true"
            className="btn btn-ghost btn-sm"
            onClick={() => setDiagSnapshot(getImageDiagnostics())}
          >
            <RefreshCw size={14} /> Raporu Yenile
          </button>
        </div>

        {diagSnapshot.recentFailures.length > 0 ? (
          <div
            style={{
              maxHeight: 220,
              overflowY: 'auto',
              fontFamily: 'monospace',
              fontSize: 12,
              background: 'rgba(0,0,0,0.4)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 10,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            {diagSnapshot.recentFailures.map((f, i) => (
              <div key={`${f.url}-${i}`} style={{ wordBreak: 'break-all', color: '#d0d5e2' }}>
                <strong style={{ color: '#ff5c6c' }}>{f.title}</strong> → {f.url}{' '}
                <span style={{ color: 'var(--text-muted)' }}>({f.reason})</span>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Henüz kaydedilen görsel hatası yok. Filmler/Diziler/Canlı TV ekranını gezdikten sonra
            &ldquo;Raporu Yenile&rdquo;ye basarak açılmayan URL&apos;leri görebilirsin.
          </div>
        )}
      </div>
    </div>
  );
};
