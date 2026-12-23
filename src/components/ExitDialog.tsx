import React from 'react';

interface TizenApplicationApi {
  application?: { getCurrentApplication(): { exit(): void } };
}

function exitApp(): void {
  (window.tizen as TizenApplicationApi | undefined)?.application?.getCurrentApplication().exit();
}

export const ExitDialog: React.FC<{ onCancel: () => void }> = ({ onCancel }) => (
  <div className="modal-backdrop" data-focus-scope="exit">
    <div className="modal-card" style={{ maxWidth: 520, padding: 36, textAlign: 'center' }}>
      <h2 style={{ marginTop: 0 }}>NovaTV'den çıkılsın mı?</h2>
      <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
        <button
          type="button"
          data-focusable="true"
          className="btn btn-accent"
          autoFocus
          onClick={exitApp}
        >
          Çık
        </button>
        <button type="button" data-focusable="true" className="btn btn-ghost" onClick={onCancel}>
          Vazgeç
        </button>
      </div>
    </div>
  </div>
);
