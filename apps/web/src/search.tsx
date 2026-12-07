import { useEffect, useRef, useState } from 'react';
import { Box, CalendarDays, MapPin, Search } from 'lucide-react';
import { api, errorMessage } from './api';
import type { Workspace } from './api';
import { Notice } from './forms';

export interface SearchHit {
  id: string; workspaceId: string; name: string; subtitle: string; type: 'asset' | 'location' | 'loan' | 'event';
}
interface Response {
  assets: { id: string; workspaceId: string; name: string; inventoryNumber: string }[];
  locations: { id: string; workspaceId: string; name: string; code: string }[];
  bookings: { id: string; workspaceId: string; name: string; type: 'LOAN' | 'EVENT' }[];
}
const icons = { asset: Box, location: MapPin, loan: CalendarDays, event: CalendarDays };

export function SearchBox({ areas, onSelect }: { areas: Workspace[]; onSelect: (hit: SearchHit) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [results, setResults] = useState<SearchHit[]>();
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (event.key === 'Escape' && open) setOpen(false);
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      setOpen(true);
      requestAnimationFrame(() => input.current?.focus());
    }
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [open]);
  useEffect(() => {
    if (!open || value.trim().length < 2) { setResults(undefined); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setError('');
      void api<Response>(`/search?q=${encodeURIComponent(value.trim())}`, { signal: controller.signal }).then((response) => {
        if (controller.signal.aborted) return;
        setResults([
          ...response.assets.map((item) => ({ ...item, type: 'asset' as const, subtitle: item.inventoryNumber })),
          ...response.locations.map((item) => ({ ...item, type: 'location' as const, subtitle: item.code })),
          ...response.bookings.map((item) => ({ ...item, type: item.type === 'LOAN' ? 'loan' as const : 'event' as const,
            subtitle: item.type === 'LOAN' ? 'Ausleihe' : 'Veranstaltung' })),
        ]);
      }).catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, value]);

  function select(hit: SearchHit) {
    void onSelect(hit).then(() => { setOpen(false); setValue(''); }).catch((issue: unknown) => setError(errorMessage(issue)));
  }

  return <div className="notifications">
    <button className="icon-button" aria-label="Globale Suche" aria-expanded={open} onClick={() => {
      setOpen(!open);
      if (!open) requestAnimationFrame(() => input.current?.focus());
    }}><Search size={18} /></button>
    {open && <section className="panel notification-panel search-panel" aria-label="Globale Suche">
      <label>Bereiche durchsuchen<input ref={input} value={value} onChange={(event) => setValue(event.target.value)} maxLength={100}
        onKeyDown={(event) => { if (event.key === 'Enter' && results?.[0]) select(results[0]); }} /></label>
      {error && <Notice error>{error}</Notice>}
      {results?.length === 0 && <p className="muted">Keine Treffer.</p>}
      <ul className="entry-list">{results?.map((hit) => {
        const Icon = icons[hit.type];
        return <li key={hit.id}><button className="item-link" onClick={() => select(hit)}><span className="item-icon"><Icon size={16} /></span>
          <span><strong>{hit.name}</strong><small>{hit.subtitle} · {areas.find(({ id }) => id === hit.workspaceId)?.name}</small></span>
        </button></li>;
      })}</ul>
      <button className="text-button" onClick={() => setOpen(false)}>Schließen</button>
    </section>}
  </div>;
}
