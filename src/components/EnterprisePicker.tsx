/**
 * Type-to-search enterprise picker: type part of the name, organisation,
 * district or community council and pick from the matches (mouse, tap or
 * ↑/↓ + Enter).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { Item } from '../lib/data';
import { inputCls } from './ui';

export function EnterprisePicker({
  items,
  value,
  onChange,
  orgName,
  autoFocus,
}: {
  items: Item[];
  value: string;
  onChange: (trackingId: string) => void;
  orgName?: (it: Item) => string | null | undefined;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const selected = items.find((i) => i.id === value);

  const matches = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hay = (it: Item) => [it.name, orgName?.(it), it.district, it.community_council, it.enterprise_type].filter(Boolean).join(' ').toLowerCase();
    const res = words.length ? items.filter((it) => words.every((w) => hay(it).includes(w))) : items;
    // names starting with the query first
    const first = q.trim().toLowerCase();
    return [...res].sort((a, b) => Number(!a.name.toLowerCase().startsWith(first)) - Number(!b.name.toLowerCase().startsWith(first)) || a.name.localeCompare(b.name));
  }, [items, q, orgName]);

  useEffect(() => setHi(0), [q]);
  useEffect(() => {
    const close = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [hi]);

  const pick = (it: Item) => {
    onChange(it.id);
    setQ('');
    setOpen(false);
  };

  if (selected && !open) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border border-brand/40 bg-brand-light px-3 py-2 text-sm">
        <span className="min-w-0">
          <span className="font-medium">{selected.name}</span>
          <span className="text-slate-500"> — {selected.district}</span>
        </span>
        <button
          type="button"
          onClick={() => {
            onChange('');
            setOpen(true);
          }}
          className="rounded p-0.5 text-slate-500 hover:bg-white hover:text-slate-800"
          title="Change enterprise"
        >
          <X size={16} />
        </button>
      </div>
    );
  }

  return (
    <div ref={box} className="relative">
      <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
      <input
        className={`${inputCls} pl-9`}
        placeholder="Type a name, village or district…"
        value={q}
        autoFocus={autoFocus}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setHi((h) => Math.min(h + 1, matches.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHi((h) => Math.max(h - 1, 0));
          } else if (e.key === 'Enter' && open && matches[hi]) {
            e.preventDefault();
            pick(matches[hi]);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
      />
      {open && (
        <ul ref={list} className="absolute z-10 mt-1 max-h-64 w-full overflow-y-auto rounded-md border bg-white py-1 text-sm shadow-lg">
          {matches.length === 0 && <li className="px-3 py-2 text-slate-500">No enterprise matches “{q}”.</li>}
          {matches.slice(0, 100).map((it, i) => (
            <li
              key={it.id}
              data-i={i}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(it);
              }}
              onMouseEnter={() => setHi(i)}
              className={`cursor-pointer px-3 py-1.5 ${i === hi ? 'bg-brand-light' : ''}`}
            >
              <div className="font-medium">{it.name}</div>
              <div className="text-xs text-slate-500">
                {[orgName?.(it) !== it.name ? orgName?.(it) : null, it.district, it.community_council].filter(Boolean).join(' · ')}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
