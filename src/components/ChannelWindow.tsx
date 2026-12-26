import React, { useLayoutEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import type { LiveChannel } from '../types/iptv';
import { ChannelBadgeFallback, SmartImage } from './SmartImage';

// A 60px row plus space for the focus outline. Keep a few rows on both
// sides so a repeated D-pad event always has a mounted sibling.
const ROW = 70;
const EXTRA = 8;

interface Props {
  channels: LiveChannel[];
  activeId: string;
  onSelect: (channel: LiveChannel) => void;
}

export const ChannelWindow = React.memo(({ channels, activeId, onSelect }: Props) => {
  const box = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 0 });

  const update = (el: HTMLDivElement) => {
    const first = Math.max(0, Math.floor(el.scrollTop / ROW));
    const start = Math.max(0, first - EXTRA);
    const end = Math.min(channels.length, first + Math.ceil(el.clientHeight / ROW) + EXTRA + 1);
    setRange(prev => prev.start === start && prev.end === end ? prev : { start, end });
  };

  useLayoutEffect(() => {
    const el = box.current!;
    const index = channels.findIndex(ch => ch.id === activeId);
    el.scrollTop = Math.max(0, (index + 0.5) * ROW - el.clientHeight / 2);
    const resize = () => update(el);
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [channels, activeId]);

  return (
    <div ref={box} className="channel-window" onScroll={event => update(event.currentTarget)}>
      <div style={{ height: channels.length * ROW, padding: `${range.start * ROW + 5}px 12px 0 8px` }}>
        {channels.slice(range.start, range.end).map(ch => {
          const active = ch.id === activeId;
          return (
            <button key={ch.id} type="button" data-focusable="true"
              className={`track-option ${active ? 'active' : ''}`}
              style={{ height: ROW - 10, marginBottom: 10, gap: 12, justifyContent: 'flex-start' }}
              onClick={() => onSelect(ch)}>
              <SmartImage src={ch.streamIcon} alt={ch.name} variant="logo" className="channel-logo"
                style={{ width: 40, height: 28 }}
                fallback={<ChannelBadgeFallback name={ch.name} style={{ width: 40, height: 28, fontSize: 9 }} />} />
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                #{ch.num} {ch.name}
              </span>
              {active && <Check size={16} color="#ff2a3c" />}
            </button>
          );
        })}
      </div>
    </div>
  );
});
