import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import QRCode from 'qrcode';
import { Download, QrCode, Smartphone, X } from 'lucide-react';
import { remoteClient, type RemoteStatus } from '../remote/remoteClient';
import { OTA_BASE_URL } from '../services/otaUpdater';
import { isTizenRuntime } from '../services/urlParser';
import { TvSearchInput } from './TvKeyboard';

const APK_DOWNLOAD_URL = `${OTA_BASE_URL}/NovaTV-Kumanda.apk`;

const STATUS_TEXT: Record<RemoteStatus, string> = {
  off: 'Kapalı',
  searching: 'Telefon aranıyor...',
  unpaired: 'Telefon bulundu, kod bekleniyor',
  paired: 'Telefon bağlı',
};

const QrSvg: React.FC<{ value: string; size?: number }> = ({ value, size = 260 }) => {
  const { modulesCount, pathData } = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const data = qr.modules.data;
    const parts: string[] = [];
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (data[r * count + c]) {
          parts.push(`M${c},${r}h1v1h-1z`);
        }
      }
    }
    return { modulesCount: count, pathData: parts.join('') };
  }, [value]);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`-3 -3 ${modulesCount + 6} ${modulesCount + 6}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="NovaTV Kumanda APK QR Kodu"
      style={{ display: 'block', background: '#ffffff', borderRadius: 16 }}
    >
      <rect x={-3} y={-3} width={modulesCount + 6} height={modulesCount + 6} fill="#ffffff" />
      <path d={pathData} fill="#090a10" />
    </svg>
  );
};

const ApkQrModal: React.FC<{ pairingCode?: string; onClose: () => void }> = ({
  pairingCode,
  onClose,
}) => {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      closeBtnRef.current?.focus({ preventScroll: true });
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

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 95 }}
      data-focus-scope="apk-qr-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-card"
        style={{
          maxWidth: 820,
          padding: 36,
          display: 'flex',
          flexDirection: 'column',
          gap: 24,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
          <h2 style={{ margin: 0, fontSize: 26, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 12 }}>
            <QrCode size={26} color="#ff2a3c" /> Kumanda APK&apos;sını Telefonuna İndir
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            data-focusable="true"
            className="btn btn-ghost"
            onClick={onClose}
          >
            <X size={18} /> Kapat
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 32, flexWrap: 'wrap' }}>
          <div
            style={{
              padding: 14,
              borderRadius: 22,
              background: '#ffffff',
              boxShadow: '0 14px 40px rgba(0, 0, 0, 0.7)',
              flexShrink: 0,
            }}
          >
            <QrSvg value={APK_DOWNLOAD_URL} size={260} />
          </div>

          <div style={{ flex: 1, minWidth: 260, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontSize: 18, fontWeight: 700, color: '#ffffff' }}>
              Android Telefonuna 3 Adımda Kur:
            </div>
            <ol
              style={{
                margin: 0,
                paddingLeft: 22,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                fontSize: 16,
                lineHeight: 1.45,
                color: '#d4d9e8',
              }}
            >
              <li>
                Telefonunun <strong>kamerasını aç</strong> ve soldaki QR kodu okut.
              </li>
              <li>
                Açılan linkten <strong>NovaTV-Kumanda.apk</strong> dosyasını indirip kur.
              </li>
              <li>
                Aynı Wi-Fi ağında uygulamayı açıp ekrandaki 6 haneli kodla TV&apos;yi eşle.
              </li>
            </ol>

            {pairingCode && (
              <div
                style={{
                  marginTop: 4,
                  padding: '12px 18px',
                  borderRadius: 12,
                  background: 'rgba(229, 9, 20, 0.14)',
                  border: '1px solid rgba(229, 9, 20, 0.45)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <span style={{ fontSize: 14, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Eşleştirme Kodu:
                </span>
                <span style={{ fontSize: 28, fontWeight: 900, letterSpacing: 6 }}>
                  {pairingCode}
                </span>
              </div>
            )}

            <div
              style={{
                fontSize: 13,
                color: 'var(--text-muted)',
                wordBreak: 'break-all',
                fontFamily: 'monospace',
              }}
            >
              {APK_DOWNLOAD_URL}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export const RemotePanel: React.FC = () => {
  const remote = useSyncExternalStore(remoteClient.subscribe, remoteClient.getSnapshot);
  const [host, setHost] = useState(remote.manualHost);
  const [qrOpen, setQrOpen] = useState(false);
  const enabled = remote.status !== 'off';

  useEffect(() => {
    remoteClient.setPairingOpen(true);
    return () => remoteClient.setPairingOpen(false);
  }, []);

  return (
    <div className="card-box">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 22, display: 'flex', alignItems: 'center', gap: 10 }}>
          <Smartphone size={22} color="#ff2a3c" /> Telefon Kumandası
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

      <button
        type="button"
        data-focusable="true"
        className="btn btn-accent"
        style={{ width: '100%' }}
        onClick={() => setQrOpen(true)}
      >
        <Download size={19} /> Kumanda APK&apos;sını Telefonuma Gönder (QR Kod)
      </button>

      {!enabled ? (
        <p style={{ margin: 0, fontSize: 15, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          Aynı Wi-Fi ağındaki Android telefondan arama yapmak, M3U göndermek ve oynatmayı yönetmek
          için aç.
        </p>
      ) : (
        <>
          {remote.status !== 'paired' && (
            <div>
              <p style={{ margin: '0 0 10px', fontSize: 15, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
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

      {qrOpen && (
        <ApkQrModal
          pairingCode={enabled && remote.status !== 'paired' ? remote.code : undefined}
          onClose={() => setQrOpen(false)}
        />
      )}
    </div>
  );
};
