import React, { useState } from 'react';
import type { Category } from '../types/iptv';

interface Props {
  categories: Category[];
  selected: string;
  onSelect: (id: string) => void;
  total: number;
  favorites?: number;
}

// Mount enough categories for the viewport. Grow ahead of the remote or
// mouse, keeping existing buttons mounted so focus and scroll stay intact.
export const CategoryList = React.memo(({ categories, selected, onSelect, total, favorites }: Props) => {
  const [limit, setLimit] = useState(32);
  const more = () => {
    if (limit < categories.length) setLimit(limit + 32);
  };
  return (
    <div className="panel-scroll" onScroll={e => {
      const box = e.currentTarget;
      if (box.scrollHeight - box.scrollTop - box.clientHeight < 480) more();
    }}>
      <button type="button" data-focusable="true"
        className={`cat-item ${selected === 'ALL' ? 'active' : ''}`} onClick={() => onSelect('ALL')}>
        <span>{favorites === undefined ? 'Tümü' : 'Tüm Kanallar'}</span>
        <span>{total}</span>
      </button>
      {favorites !== undefined && (
        <button type="button" data-focusable="true"
          className={`cat-item ${selected === 'FAV' ? 'active' : ''}`} onClick={() => onSelect('FAV')}>
          <span>★ Favori Kanallar</span>
          <span>{favorites}</span>
        </button>
      )}
      {categories.slice(0, limit).map((cat, i) => (
        <button key={cat.id} type="button" data-focusable="true"
          className={`cat-item ${selected === cat.id ? 'active' : ''}`}
          onFocus={i >= limit - 6 ? more : undefined} onClick={() => onSelect(cat.id)}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {cat.name}
          </span>
        </button>
      ))}
    </div>
  );
});
