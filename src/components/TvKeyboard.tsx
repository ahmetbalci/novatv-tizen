import { createPortal } from 'react-dom';
import { SEARCH_DELAY } from '../services/catalogSearch';
import React, { useEffect, useRef, useState } from 'react';
import { Check, Delete, Search, Space, Trash2, X } from 'lucide-react';
import { isTizenRuntime } from '../services/urlParser';

interface TvKeyboardProps {
  value: string;
  onChange: (next: string) => void;
  onSubmit?: () => void;
  urlMode?: boolean;
}

const ROWS_TR = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', 'Ğ', 'Ü'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', 'Ş', 'İ'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M', 'Ö', 'Ç'],
];

const ROWS_SYMBOLS = [
  ROWS_TR[0],
  ['.', ',', ':', ';', '!', '?', "'", '"', '-', '_'],
  ['(', ')', '[', ']', '+', '&', '/', '@', '#', '%'],
  ['*', '=', '$', '₺', '€', '£', '<', '>', '|', '~'],
];

const ROWS_URL = [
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
}) => {
  const [symbols, setSymbols] = useState(false);
  // Auto-capitalize first letter when input is empty (unless URL mode), then switch to lowercase automatically
  const [uppercase, setUppercase] = useState(!urlMode && value.length === 0);

  const activeRows = symbols ? (urlMode ? ROWS_URL : ROWS_SYMBOLS) : ROWS_TR;

  const appendKey = (k: string) => {
    const isLetter = !symbols && /[A-ZÇĞİÖŞÜ]/.test(k);
    const ch = isLetter ? (uppercase ? k : k.toLocaleLowerCase('tr-TR')) : k;
    onChange(value + ch);
    if (isLetter && uppercase) {
      setUppercase(false);
    }
  };

  const backspace = () => {
    if (!value) return;
    const next = value.slice(0, -1);
    onChange(next);
    if (next.length === 0 && !urlMode) {
      setUppercase(true);
    }
  };

  const clearAll = () => {
    onChange('');
    if (!urlMode) setUppercase(true);
  };

  return (
    <div className="tv-kb">
      {activeRows.map((row, rIdx) => (
        <div key={rIdx} className="tv-kb-row">
          {row.map((k) => {
            const label = !symbols && !uppercase ? k.toLocaleLowerCase('tr-TR') : k;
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
          className={`tv-kb-key tv-kb-action ${uppercase && !symbols ? 'active' : ''}`}
          onClick={() => setUppercase((u) => !u)}
        >
          {uppercase ? '⇧ ABC' : '⇧ abc'}
        </button>
        <button
          type="button"
          data-focusable="true"
          className={`tv-kb-key tv-kb-action ${symbols ? 'active' : ''}`}
          onClick={() => setSymbols((s) => !s)}
        >
          {symbols ? 'Harfler' : urlMode ? 'URL / #+' : 'Sembol'}
        </button>
        <button
          type="button"
          data-focusable="true"
          className="tv-kb-key tv-kb-space"
          onClick={() => onChange(`${value} `)}
        >
          <Space size={22} /> Boşluk
        </button>
        <button
          type="button"
          data-focusable="true"
          className="tv-kb-key tv-kb-action"
          onClick={backspace}
          title="Sil"
        >
          <Delete size={22} /> Sil
        </button>
        <button
          type="button"
          data-focusable="true"
          className="tv-kb-key tv-kb-action"
          onClick={clearAll}
          title="Temizle"
        >
          <Trash2 size={22} /> Temizle
        </button>
        {onSubmit && (
          <button
            type="button"
            data-focusable="true"
            className="tv-kb-key tv-kb-done"
            onClick={onSubmit}
          >
            <Check size={22} /> Tamam
          </button>
        )}
      </div>
    </div>
  );
};

interface TvDockedKeyboardProps {
  label: string;
  value: string;
  placeholder?: string;
  urlMode?: boolean;
  onChange: (next: string) => void;
  onClose: () => void;
}

/**
 * Render at the viewport level, even inside a transformed or scrolling drawer.
 * Catalog fields keep their draft here so typing does not rebuild the list.
 */
export const TvDockedKeyboard: React.FC<TvDockedKeyboardProps> = ({
  label,
  value,
  placeholder,
  urlMode = false,
  onChange,
  onClose,
}) => {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const preview = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (preview.current) preview.current.scrollLeft = preview.current.scrollWidth;
  }, [value]);

  // Preserve & restore input focus when docked keyboard opens/closes
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      const firstKey = dockRef.current?.querySelector<HTMLElement>('.tv-kb-key[data-focusable="true"]');
      firstKey?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(raf);
      if (prev && prev.isConnected) {
        requestAnimationFrame(() => {
          if (prev.isConnected) prev.focus({ preventScroll: true });
        });
      }
    };
  }, []);

  // Close cleanly with ESC / Return key without exiting the page
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.keyCode === 10009 || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return createPortal(
    <div onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}
      ref={dockRef} className="tv-kb-dock" data-focus-scope="keyboard" role="region" aria-label={label}>
      <div className="tv-kb-dock-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
          <Search size={26} color="#ff2a3c" style={{ flexShrink: 0 }} />
          <span className="tv-kb-label">
            {label}
          </span>
          <span ref={preview} className="tv-kb-dock-preview">
            {value || placeholder || 'Yazmak için harf seç...'}
          </span>
        </div>
        <button
          type="button"
          data-focusable="true"
          className="btn btn-ghost btn-sm"
          onClick={onClose}
        >
          <X size={22} /> Gizle
        </button>
      </div>

      <TvKeyboard
        value={value}
        onChange={onChange}
        onSubmit={onClose}
        urlMode={urlMode}
      />
    </div>,
    document.body
  );
};

interface TvSearchInputProps {
  onDone?: () => void;
  value: string;
  placeholder: string;
  className?: string;
  urlMode?: boolean;
  onChange: (next: string) => void;
}

/**
 * Drop-in search/text input that opens the bottom TV keyboard
 * automatically when clicked or activated with TV remote OK — while still letting
 * PC users type directly with their physical keyboard!
 */
export const TvSearchInput: React.FC<TvSearchInputProps> = ({
  value,
  placeholder,
  className = 'search-input',
  onDone,
  urlMode = false,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const tizen = isTizenRuntime();

  return (
    <>
      {tizen ? (
        <button
          type="button"
          data-focusable="true"
          className={className}
          style={{
            display: 'flex',
            alignItems: 'center',
            textAlign: 'left',
            cursor: 'pointer',
            color: value ? '#ffffff' : 'var(--text-muted)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          onClick={() => setOpen(true)}
        >
          {value || placeholder}
        </button>
      ) : (
        <input
          type="text"
          data-focusable="true"
          className={className}
          placeholder={placeholder}
          value={value}
          onClick={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.keyCode === 13) {
              e.preventDefault();
              setOpen((prev) => !prev);
            }
          }}
          onChange={(e) => onChange(e.target.value)}
        />
      )}

      {open && (
        <TvDockedKeyboard
          label={className === 'search-input' || placeholder.includes('ara...') ? 'Arama' : 'Metin girişi'}
          value={value}
          placeholder={placeholder}
          urlMode={urlMode}
          onChange={onChange}
          onClose={() => { setOpen(false); onDone?.(); }}
        />
      )}
    </>
  );
};

// Only catalog filters defer edits. Account, URL and pairing fields stay synchronous.
export function CatalogFilterInput({ value, onChange, ...props }: TvSearchInputProps) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return;
    const id = setTimeout(() => onChange(draft), SEARCH_DELAY);
    return () => clearTimeout(id);
  }, [draft, value, onChange]);
  return (
    <TvSearchInput
      {...props}
      value={draft}
      onChange={next => {
        setDraft(next);
        if (!next) onChange('');
      }}
      onDone={() => { if (draft !== value) onChange(draft); }}
    />
  );
}
