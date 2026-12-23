import React from 'react';
import {
  Clapperboard,
  Film,
  Heart,
  Home,
  Search,
  Settings,
  Tv,
  type LucideIcon,
} from 'lucide-react';
import type { NavSection } from '../types/iptv';
import { isTizenRuntime } from '../services/urlParser';

interface SidebarProps {
  active: NavSection;
  accountName: string;
  onSelect: (section: NavSection) => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: LucideIcon }> = [
  { id: 'search', label: 'Ara', icon: Search },
  { id: 'home', label: 'Ana Sayfa', icon: Home },
  { id: 'live', label: 'Canlı TV', icon: Tv },
  { id: 'movies', label: 'Filmler', icon: Film },
  { id: 'series', label: 'Diziler', icon: Clapperboard },
  { id: 'favorites', label: 'Listem & Geçmiş', icon: Heart },
  { id: 'accounts', label: 'Hesaplar & Ayarlar', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({ active, accountName, onSelect }) => {
  const tizen = isTizenRuntime();

  return (
    <aside className="sidebar" aria-label="Ana Menü">
      <div className="sidebar-brand">
        <div className="brand-mark">N</div>
        <div className="brand-text">
          <span className="brand-title">NovaTV</span>
          <span className="brand-sub">S90D OLED Edition</span>
        </div>
      </div>

      <nav className="sidebar-nav">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-focusable="true"
              className={`nav-btn ${isActive ? 'active' : ''}`}
              onClick={() => onSelect(item.id)}
              title={item.label}
            >
              <Icon size={22} />
              <span className="nav-label">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-footer">
        <div className="runtime-pill" title={accountName}>
          <span className="runtime-dot" />
          <span className="nav-label" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {tizen ? 'Tizen AVPlay' : 'PC Test Modu'} • {accountName}
          </span>
        </div>
      </div>
    </aside>
  );
};
