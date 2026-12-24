import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Smartphone } from 'lucide-react';
import { remoteClient, type RemoteStatus } from '../remote/remoteClient';
import { isTizenRuntime } from '../services/urlParser';
import { TvSearchInput } from './TvKeyboard';

const STATUS_TEXT: Record<RemoteStatus, string> = {
  off: 'Kapalı',
  searching: 'Telefon aranıyor...',
  unpaired: 'Telefon bulundu, kod bekleniyor',
  paired: 'Telefon bağlı',
};

export const RemotePanel: React.FC = () => {
  const remote = useSyncExternalStore(remoteClient.subscribe, remoteClient.getSnapshot);
  const [host, setHost] = useState(remote.manualHost);
  const enabled = remote.status !== 'off';

  useEffect(() => {
    remoteClient.setPairingOpen(true);
    return () => remoteClient.setPairingOpen(false);
  }, []);

  return (
    <div className="card-box">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0, fontSize: 20, display: 'flex', alignItems: 'center', gap: 10 }}>
          <Smartphone size={20} color="#ff2a3c" /> Telefon Kumandası
        </h2>
        <span className="badge">{STATUS_TEXT[remote.status]}</span>
      </div>

      <div className="chip-row">
        <button
          type="button"
          data-focusable="true"
          className={`chip-btn ${enabled ? 'active' : ''}`}
          onClick={() => remoteClient.setEnabled(true)}
        >
          Açık
        </button>
        <button
          type="button"
          data-focusable="true"
          className={`chip-btn ${enabled ? '' : 'active'}`}
          onClick={() => remoteClient.setEnabled(false)}
        >
          Kapalı
        </button>
        {remote.hasPairedPhone && (
          <button
            type="button"
            data-focusable="true"
            className="chip-btn"
            onClick={() => remoteClient.forgetPhones()}
          >
            Eşleşen Telefonları Sil
          </button>
        )}
      </div>

      {!enabled ? (
        <p style={{ margin: 0, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          Aynı Wi-Fi ağındaki telefondan arama yapmak ve oynatmayı yönetmek için aç.
        </p>
      ) : (
        <>
          {remote.status !== 'paired' && (
            <div>
              <p style={{ margin: '0 0 10px', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                Telefonunda NovaTV Kumanda uygulamasını aç ve bu kodu gir:
              </p>
              <div style={{ fontSize: 44, fontWeight: 800, letterSpacing: 10 }}>{remote.code}</div>
            </div>
          )}

          <div className="field-group">
            <span className="field-label">
              {isTizenRuntime()
                ? 'Telefon bulunamazsa uygulamada yazan adres'
                : 'Uygulamada yazan telefon adresi (PC telefonu kendisi arayamaz)'}
            </span>
            <TvSearchInput
              className="search-input"
              placeholder="192.168.1.41"
              urlMode
              value={host}
              onChange={(next) => {
                setHost(next);
                remoteClient.setManualHost(next);
              }}
            />
          </div>
        </>
      )}
    </div>
  );
};
