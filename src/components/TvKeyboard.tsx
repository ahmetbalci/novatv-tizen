import React, { useState } from 'react';
import { Check, Delete, Space, Trash2, X } from 'lucide-react';

interface TvKeyboardProps {
  value: string;
  onChange: (next: string) => void;
  onSubmit?: () => void;
  urlMode?: boolean;
  compact?: boolean;
}

const ROWS_TR = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', 'Ğ', 'Ü'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', 'Ş', 'İ'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M', 'Ö', 'Ç'],
];

const ROWS_SYMBOLS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  [':', '/', '.', '?', '=', '&', '_', '-', '@', '#'],
  ['http://', 'https://', '.com', '.xyz', ':8080', '.php'],
  ['get.php?', 'username=', '&password=', '&type=m3u_plus&output=ts'],
];

export const TvKeyboard: React.FC<TvKeyboardProps> = ({
  value,
  onChange,
  onSubmit,
  urlMode = false,
  compact = false,
}) => {
  const [symbols, setSymbols] = useState(false);
  const [lowercase, setLowercase] = useState(urlMode);

  const activeRows = symbols ? ROWS_SYMBOLS : ROWS_TR;

  const appendKey = (k: string) => {
    const ch = !symbols && lowercase ? k.toLocaleLowerCase('tr-TR') : k;
    onChange(value + ch);
  };

  const backspace = () => {
    if (!value) return;
    onChange(value.slice(0, -1));
  };

  return (
    <div className={`tv-kb ${compact ? 'tv-kb-compact' : ''}`}>
      {activeRows.map((row, rIdx) => (
        <div key={rIdx} className="tv-kb-row">
          {row.map((k) => {
            const label = !symbols && lowercase ? k.toLocaleLowerCase('tr-TR') : k;
            const isWide = k.length > 2;
            return (
              <button
                key={k}
                type="button"
                data-focusable="true"
                className={`tv-kb-key ${isWide ? 'tv-kb-key-token' : ''}`}
                onClick={() => appendKey(k)}
              >
                {label}
              </button>
            );
          })}
        </div>
      ))}

      <div className="tv-kb-row tv-kb-actions">
        <button
          type="button"
          data-focusable="true"
          className="tv-kb-key tv-kb-action"
          onClick={() => setLowercase((l) => !l)}
        >
          {lowercase ? 'ABC' : 'abc'}
        </button>
        <button
          type="button"
          data-focusable="true"
          className={`tv-kb-key tv-kb-action ${symbols ? 'active' : ''}`}
          onClick={() => setSymbols((s) => !s)}
        >
          {symbols ? 'Harfler' : 'Sembol / URL'}
        </button>
        <button
          type="button"
          data-focusable="true"
          className="tv-kb-key tv-kb-space"
          onClick={() => onChange(`${value} `)}
        >
          <Space size={16} /> Boşluk
        </button>
        <button
          type="button"
          data-focusable="true"
          className="tv-kb-key tv-kb-action"
          onClick={backspace}
          title="Sil"
        >
          <Delete size={16} /> Sil
        </button>
        <button
          type="button"
          data-focusable="true"
          className="tv-kb-key tv-kb-action"
          onClick={() => onChange('')}
          title="Temizle"
        >
          <Trash2 size={16} /> Temizle
        </button>
        {onSubmit && (
          <button
            type="button"
            data-focusable="true"
            className="tv-kb-key tv-kb-done"
            onClick={onSubmit}
          >
            <Check size={16} /> Tamam
          </button>
        )}
      </div>
    </div>
  );
};

interface TvKeyboardModalProps {
  title: string;
  value: string;
  placeholder?: string;
  urlMode?: boolean;
  onChange: (next: string) => void;
  onClose: () => void;
}

export const TvKeyboardModal: React.FC<TvKeyboardModalProps> = ({
  title,
  value,
  placeholder,
  urlMode = false,
  onChange,
  onClose,
}) => {
  return (
    <div
      className="modal-backdrop"
      data-focus-scope="modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="tv-kb-modal">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 20 }}>{title}</h3>
          <button
            type="button"
            data-focusable="true"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
          >
            <X size={16} /> Kapat
          </button>
        </div>

        <input
          type="text"
          data-focusable="true"
          className="search-input"
          style={{ width: '100%', height: 52, fontSize: 17 }}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />

        <TvKeyboard
          value={value}
          onChange={onChange}
          onSubmit={onClose}
          urlMode={urlMode}
        />
      </div>
    </div>
  );
};
