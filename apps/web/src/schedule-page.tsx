import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, ClipboardList, Plus } from 'lucide-react';
import { conditions } from '@stage/shared';
import type { Asset } from '@stage/shared';
import { api, errorMessage, RequestError, timeLabel } from './api';
import type { Workspace } from './api';
import type { Person } from './asset-editor';
import { ActionForm, field, Notice } from './forms';
import { cachedRead, enqueueWorkflow } from './offline';

type BookingType = 'LOAN' | 'EVENT';
type Mode = 'loans' | 'events' | 'calendar';
interface Booking {
  id: string; type: BookingType; name: string; borrowerId: string | null; externalContact: string | null; venue: string | null;
  notes: string | null; startAt: string; endAt: string; version: string; status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED'; overdue: boolean;
}
interface BookingLine {
  id: string; assetId: string; name: string; inventoryNumber: string; quantity: string; packed: string; returned: string; unit: string | null;
  conditionBefore: keyof typeof conditions | null;
  returns: { id: string; quantity: string; conditionAfter: keyof typeof conditions | null; returnedAt: string; note: string | null }[];
}
interface BookingDetails extends Booking { items: BookingLine[] }
interface Selection { id: string; name: string; inventoryNumber: string; quantity: string }
interface BookingRows { items: Booking[]; next: string | null }
const status = { ACTIVE: 'Aktiv', COMPLETED: 'Abgeschlossen', CANCELLED: 'Storniert' };
const route = (type: BookingType) => type === 'LOAN' ? 'loans' : 'events';

function dateTime(value: Date) {
  return new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function LinesEditor({ path, items, onItems }: {
  path: string; items: Selection[]; onItems: (items: Selection[]) => void;
}) {
  const [results, setResults] = useState<Asset[]>([]);
  return <div className="lines-editor">
    <ActionForm compact label="Gegenstände suchen" onAction={async (form) => {
      const result = await api<{ items: Asset[] }>(`${path}/assets?limit=30&q=${encodeURIComponent(field(form, 'q'))}`);
      setResults(result.items);
    }}><label>Name oder Inventarnummer<input name="q" maxLength={100} required /></label></ActionForm>
    <ul className="entry-list">{results.filter((result) => !items.some(({ id }) => id === result.id)).map((item) => <li key={item.id}>
      <span>{item.name} <code>{item.inventoryNumber}</code></span>
      <button className="button secondary" onClick={() => onItems([...items, { ...item, quantity: '1' }])}>Hinzufügen</button>
    </li>)}</ul>
    <ul className="entry-list">{items.map((item) => <li key={item.id}>
      <div><strong>{item.name}</strong><small>{item.inventoryNumber}</small></div>
      <label>Menge<input inputMode="decimal" value={item.quantity} required
        onChange={(event) => onItems(items.map((entry) => entry.id === item.id ? { ...entry, quantity: event.target.value } : entry))} /></label>
      <button className="button secondary" onClick={() => onItems(items.filter(({ id }) => id !== item.id))}>Entfernen</button>
    </li>)}</ul>
  </div>;
}

function BookingEditor({ type, root, people, item, initialAsset, onSaved }: {
  type: BookingType; root: string; people: Person[]; item?: BookingDetails; initialAsset?: Asset; onSaved: (item: BookingDetails) => Promise<void>;
}) {
  const loan = type === 'LOAN';
  const [recipient, setRecipient] = useState<'internal' | 'external'>(item?.borrowerId ? 'internal' : 'external');
  const [selected, setSelected] = useState<Selection[]>(initialAsset ? [{ ...initialAsset, quantity: '1' }] : []);
  const [alternatives, setAlternatives] = useState<{ assetId: string; alternatives: Omit<Selection, 'quantity'>[] }>();
  const requestId = useRef<{ key: string; signature: string }>(null);
  const initialStart = item ? new Date(item.startAt) : new Date();
  const initialEnd = item ? new Date(item.endAt) : new Date(initialStart.getTime() + 86400_000);
  return <section className="panel">
    <h2>{item ? 'Buchung bearbeiten' : loan ? 'Ausleihe erfassen' : 'Veranstaltung erfassen'}</h2>
    {!item && <LinesEditor path={root} items={selected} onItems={setSelected} />}
    {alternatives && <div className="secret-box">
      <strong>Verfügbare Alternativen</strong>
      {alternatives.alternatives.length ? alternatives.alternatives.map((alternative) => <button key={alternative.id}
        className="button secondary" onClick={() => {
          setSelected(selected.map((entry) => entry.id === alternatives.assetId ? { ...alternative, quantity: entry.quantity } : entry));
          setAlternatives(undefined);
        }}>{alternative.name} · {alternative.inventoryNumber}</button>) : <p>Es wurden keine passenden Alternativen gefunden.</p>}
    </div>}
    <ActionForm compact label={item ? 'Änderungen speichern' : loan ? 'Ausleihe buchen' : 'Veranstaltung speichern'} onAction={async (form) => {
      const body = {
        name: field(form, 'name'), startAt: new Date(field(form, 'startAt')).toISOString(),
        endAt: new Date(field(form, 'endAt')).toISOString(), notes: field(form, 'notes'),
        ...(loan ? (recipient === 'internal' ? { borrowerId: field(form, 'borrowerId') } : { externalContact: field(form, 'contact') })
          : { venue: field(form, 'venue') }),
        ...(!item && { items: selected.map((entry) => ({ assetId: entry.id, quantity: entry.quantity.replace(',', '.') })) }),
      };
      const signature = JSON.stringify(body);
      if (requestId.current?.signature !== signature) requestId.current = { signature, key: crypto.randomUUID() };
      try {
        const saved = await api<BookingDetails>(`${root}/${route(type)}${item ? `/${item.id}` : ''}`, {
          method: item ? 'PATCH' : 'POST', ...(item && { version: item.version }),
          body, operationId: requestId.current.key,
        });
        await onSaved(saved);
      } catch (issue) {
        if (!item && issue instanceof RequestError && issue.code === 'RESERVATION_CONFLICT') {
          setAlternatives(issue.details as NonNullable<typeof alternatives>);
        }
        throw issue;
      }
    }}>
      <label>Bezeichnung<input name="name" defaultValue={item?.name} required maxLength={150} /></label>
      <div className="field-pair">
        <label>Beginn<input name="startAt" type="datetime-local" defaultValue={dateTime(initialStart)} required /></label>
        <label>{loan ? 'Rückgabetermin' : 'Ende'}<input name="endAt" type="datetime-local" defaultValue={dateTime(initialEnd)} required /></label>
      </div>
      {loan ? <>
        <label>Empfängerart<select value={recipient} onChange={(event) => setRecipient(event.target.value as typeof recipient)}>
          <option value="external">Extern</option><option value="internal">Bereichsmitglied</option>
        </select></label>
        {recipient === 'internal' ? <label>Bereichsmitglied<select name="borrowerId" defaultValue={item?.borrowerId ?? ''} required>
          <option value="" disabled>Person auswählen</option>{people.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}
        </select></label> : <label>Externer Empfänger<input name="contact" defaultValue={item?.externalContact ?? ''} required maxLength={200} /></label>}
      </> : <label>Veranstaltungsort<input name="venue" defaultValue={item?.venue ?? ''} maxLength={200} /></label>}
      <label>Notizen<textarea name="notes" rows={2} defaultValue={item?.notes ?? ''} maxLength={1000} /></label>
    </ActionForm>
  </section>;
}

function BookingPanel({ item, root, people, writable, onSaved, onClose }: {
  item: BookingDetails; root: string; people: Person[]; writable: boolean;
  onSaved: (value: BookingDetails) => Promise<void>; onClose: () => void;
}) {
  const loan = item.type === 'LOAN';
  const editable = writable && item.status === 'ACTIVE';
  const path = `${root}/${route(item.type)}/${item.id}`;
  const [editing, setEditing] = useState(false);
  const [reservations, setReservations] = useState<Selection[]>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [alternativeIds, setAlternatives] = useState<{ assetId: string; alternatives: Omit<Selection, 'quantity'>[] }>();
  const operations = useRef(new Map<string, { signature: string; id: string }>());
  async function submit(action: string, url: string, body: Record<string, unknown>) {
    const signature = JSON.stringify(body);
    const previous = operations.current.get(action);
    const id = previous?.signature === signature ? previous.id : crypto.randomUUID();
    operations.current.set(action, { signature, id });
    try {
      const updated = await api<BookingDetails>(url, { method: 'POST', operationId: id, body });
      operations.current.delete(action);
      setNotice('');
      await onSaved(updated);
    } catch (issue) {
      if (!(issue instanceof TypeError) || action !== 'scan') throw issue;
      await enqueueWorkflow(root.slice('/workspaces/'.length), { action: 'packing.scan', entityId: item.id, operationId: id, payload: body });
      operations.current.delete(action);
      setNotice('Packscan lokal gespeichert. Die Packliste wird beim Synchronisieren geprüft.');
    }
  }
  return <div className="page-stack">
    <section className="panel">
      <header className="page-toolbar">
        <div><h2>{item.name}</h2><p className="muted">{timeLabel(item.startAt)} – {timeLabel(item.endAt)}</p></div>
        <button className="button secondary" onClick={onClose}>Schließen</button>
      </header>
      {error && <Notice error>{error}</Notice>}
      {notice && <Notice>{notice}</Notice>}
      <p>{item.overdue ? 'Rückgabe überfällig' : status[item.status]}</p>
      {item.borrowerId && <p>Empfänger {people.find((person) => person.id === item.borrowerId)?.displayName ?? 'Ehemaliges Bereichsmitglied'}</p>}
      {item.externalContact && <p>Empfänger {item.externalContact}</p>}
      {item.venue && <p>Ort {item.venue}</p>}
      {item.notes && <p>{item.notes}</p>}
      {editable && <div className="button-row">
        <button className="button secondary" onClick={() => setEditing(!editing)}>{editing ? 'Bearbeitung abbrechen' : 'Buchung bearbeiten'}</button>
        {!loan && <button className="button secondary" onClick={() => setReservations(item.items.map((row) => ({ ...row, id: row.assetId })))}>
          Reservierungen bearbeiten
        </button>}
        {!loan && <button className="button secondary" onClick={() => {
          if (!window.confirm('Diese Veranstaltung abschließen?')) return;
          void api<BookingDetails>(`${path}/complete`, { method: 'POST', version: item.version }).then(onSaved).catch((issue: unknown) => setError(errorMessage(issue)));
        }}>Veranstaltung abschließen</button>}
        {(!loan || new Date(item.startAt) > new Date()) && <button className="button secondary" onClick={() => {
          if (!window.confirm('Diese Buchung stornieren und die Reservierungen freigeben?')) return;
          void api(path, { method: 'DELETE', version: item.version }).then(async () => onSaved(await api<BookingDetails>(path)))
            .catch((issue: unknown) => setError(errorMessage(issue)));
        }}>Stornieren</button>}
      </div>}
    </section>
    {editing && <BookingEditor key={item.version} type={item.type} root={root} people={people} item={item}
      onSaved={async (saved) => { setEditing(false); await onSaved(saved); }} />}
    {reservations && <section className="panel">
      <h2>Reservierungen</h2>
      <LinesEditor path={root} items={reservations} onItems={setReservations} />
      {alternativeIds && <div className="secret-box">
        <strong>Verfügbare Alternativen</strong>
        {alternativeIds.alternatives.map((alternative) => <button key={alternative.id} className="button secondary" onClick={() => {
          setReservations(reservations.map((entry) => entry.id === alternativeIds.assetId ? { ...alternative, quantity: entry.quantity } : entry));
          setAlternatives(undefined);
        }}>{alternative.name} · {alternative.inventoryNumber}</button>)}
        {alternativeIds.alternatives.length === 0 && <p>Es wurden keine passenden Alternativen gefunden.</p>}
      </div>}
      <ActionForm compact label="Reservierungen speichern" onAction={async () => {
        try {
          const updated = await api<BookingDetails>(`${path}/reservations`, { method: 'PUT', version: item.version, body: {
            items: reservations.map((entry) => ({ assetId: entry.id, quantity: entry.quantity.replace(',', '.') })),
          } });
          setReservations(undefined);
          await onSaved(updated);
        } catch (issue) {
          if (issue instanceof RequestError && issue.code === 'RESERVATION_CONFLICT') setAlternatives(issue.details as NonNullable<typeof alternativeIds>);
          throw issue;
        }
      }}><p className="muted">Die verfügbare Menge wird für den gesamten Zeitraum geprüft.</p></ActionForm>
      <button className="text-button" onClick={() => setReservations(undefined)}>Abbrechen</button>
    </section>}
    <section className="panel">
      <h2><ClipboardList size={19} /> {loan ? 'Gegenstände und Rückgaben' : 'Packliste'}</h2>
      {item.items.length === 0 && <p className="muted">Für diese Buchung sind keine Gegenstände reserviert.</p>}
      {!loan && editable && <ActionForm key={item.version} compact label="Scan speichern" onAction={(form) => submit(
        'scan', `${root}/packing-lists/${item.id}/scan`, {
          code: field(form, 'code'), quantity: field(form, 'quantity').replace(',', '.'), action: field(form, 'action'),
        },
      )}>
        <div className="field-pair">
          <label>Inventarnummer<input name="code" autoComplete="off" maxLength={200} required /></label>
          <label>Menge<input name="quantity" inputMode="decimal" defaultValue="1" required /></label>
        </div>
        <label>Aktion<select name="action"><option value="PACK">Packen</option><option value="RETURN">Rückpacken</option></select></label>
      </ActionForm>}
      <ul className="entry-list">{item.items.map((row) => <li key={row.id}>
        <div>
          <strong>{row.name}</strong><small><code>{row.inventoryNumber}</code></small>
          <small>{row.quantity} {row.unit ?? 'Stück'} · {loan ? 'Zurück' : `Gepackt ${row.packed} · Zurück`} {row.returned}</small>
          {loan && row.conditionBefore && <small>Zustand bei Ausleihe {conditions[row.conditionBefore]}</small>}
          {row.returns.map((entry) => <small key={entry.id}>
            {timeLabel(entry.returnedAt)} · {entry.quantity} zurück
            {entry.conditionAfter && ` · ${conditions[entry.conditionAfter]}`}{entry.note && ` · ${entry.note}`}
          </small>)}
        </div>
        {loan && editable && new Date(item.startAt) <= new Date() && row.quantity !== row.returned && <details className="editor-group">
          <summary>Rückgabe erfassen</summary>
          <ActionForm key={item.version} compact label="Rückgabe buchen" onAction={(form) => submit(row.id, `${path}/returns`, {
            assetId: row.assetId, quantity: field(form, 'quantity').replace(',', '.'),
            ...(field(form, 'condition') && { conditionAfter: field(form, 'condition') }), note: field(form, 'note'),
          })}>
            <label>Menge<input name="quantity" inputMode="decimal" defaultValue="1" required /></label>
            <label>Zustand<select name="condition"><option value="">Keine Angabe</option>
              {Object.entries(conditions).map(([key, value]) => <option value={key} key={key}>{value}</option>)}
            </select></label>
            <label>Notiz<input name="note" maxLength={1000} /></label>
          </ActionForm>
        </details>}
      </li>)}</ul>
    </section>
  </div>;
}

function MonthCalendar({ root, onSelect }: { root: string; onSelect: (item: Booking) => void }) {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [error, setError] = useState('');
  const initialDay = (month.getDay() + 6) % 7;
  const monthDays = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const count = Math.ceil((initialDay + monthDays) / 7) * 7;
  const start = new Date(month.getFullYear(), month.getMonth(), 1 - initialDay);
  const end = new Date(month.getFullYear(), month.getMonth(), 1 - initialDay + count);
  const startAt = start.toISOString();
  const endAt = end.toISOString();
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ startAt, endAt });
    void api<Booking[]>(`${root}/calendar?${params}`, { signal: controller.signal }).then((items) => {
      if (!controller.signal.aborted) setBookings(items);
    }).catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [root, startAt, endAt]);
  const change = (offset: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + offset, 1));
  return <section className="panel">
    <div className="page-toolbar"><h2><CalendarDays size={19} /> {month.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</h2>
      <div className="button-row">
        <button className="icon-button" aria-label="Vorheriger Monat" onClick={() => change(-1)}><ChevronLeft size={17} /></button>
        <button className="icon-button" aria-label="Nächster Monat" onClick={() => change(1)}><ChevronRight size={17} /></button>
      </div>
    </div>
    {error && <Notice error>{error}</Notice>}
    <div className="table-scroll"><div className="month-grid">
      {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((day) => <strong className="calendar-day-name" key={day}>{day}</strong>)}
      {Array.from({ length: count }, (_, index) => {
        const day = new Date(month.getFullYear(), month.getMonth(), index - initialDay + 1);
        const next = new Date(month.getFullYear(), month.getMonth(), index - initialDay + 2);
        return <div className="calendar-cell" data-other-month={day.getMonth() !== month.getMonth()} key={day.toISOString()}>
          <time dateTime={day.toISOString()}>{day.getDate()}</time>
          {bookings.filter((entry) => new Date(entry.startAt) < next && new Date(entry.endAt) > day).map((entry) =>
            <button type="button" className="calendar-entry" data-type={entry.type} key={entry.id} onClick={() => onSelect(entry)}
              title={`${entry.type === 'LOAN' ? 'Ausleihe' : 'Veranstaltung'} · ${entry.name}`}>{entry.name}</button>)}
        </div>;
      })}
    </div></div>
  </section>;
}

export function SchedulePage({ workspace, initial, initialAsset, initialBooking }: {
  workspace: Workspace; initial: 'loans' | 'events'; initialAsset?: Asset; initialBooking?: string;
}) {
  const root = `/workspaces/${workspace.id}`;
  const writable = workspace.permissions.includes('inventory.write');
  const [mode, setMode] = useState<Mode>(initial);
  const [bookings, setBookings] = useState<BookingRows>();
  const [people, setPeople] = useState<Person[]>([]);
  const [detail, setDetail] = useState<BookingDetails>();
  const [creating, setCreating] = useState(Boolean(initialAsset));
  const [error, setError] = useState('');
  const [calendarVersion, refreshCalendar] = useState(0);

  const get = useCallback((signal?: AbortSignal) => mode === 'calendar' ? Promise.resolve(undefined)
    : cachedRead<BookingRows>(workspace.id, `${root}/${mode}`, signal), [root, mode, workspace.id]);

  useEffect(() => {
    const browser = new AbortController();
    void get(browser.signal).then((value) => { if (!browser.signal.aborted) setBookings(value); })
      .catch((issue: unknown) => { if (!browser.signal.aborted) setError(errorMessage(issue)); });
    return () => browser.abort();
  }, [get]);

  useEffect(() => {
    const browser = new AbortController();
    void cachedRead<{ people: Person[] }>(workspace.id, `${root}/catalog`, browser.signal).then((catalog) => setPeople(catalog.people))
      .catch((issue: unknown) => { if (!browser.signal.aborted) setError(errorMessage(issue)); });
    return () => browser.abort();
  }, [root, workspace.id]);

  useEffect(() => {
    if (!initialBooking) return;
    const controller = new AbortController();
    void cachedRead<BookingDetails>(workspace.id, `${root}/${initial}/${initialBooking}`, controller.signal)
      .then(setDetail).catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [initialBooking, root, workspace.id, initial]);

  function open(item: Booking) {
    setCreating(false);
    void cachedRead<BookingDetails>(workspace.id, `${root}/${route(item.type)}/${item.id}`).then(setDetail)
      .catch((issue: unknown) => setError(errorMessage(issue)));
  }

  async function saved(item: BookingDetails) {
    setCreating(false);
    setDetail(item);
    setBookings(await get());
    refreshCalendar((value) => value + 1);
  }

  return <div className="page-stack">
    <div className="page-toolbar">
      <div className="page-heading"><h1>{mode === 'loans' ? 'Ausleihen' : mode === 'events' ? 'Veranstaltungen' : 'Kalender'}</h1>
        <p>{workspace.name}</p></div>
      {writable && mode !== 'calendar' && !creating && <button className="button primary" onClick={() => { setDetail(undefined); setCreating(true); }}>
        <Plus size={17} /> {mode === 'loans' ? 'Neue Ausleihe' : 'Neue Veranstaltung'}
      </button>}
    </div>
    {error && <Notice error>{error}</Notice>}
    <div className="segmented" aria-label="Planungsansicht">{([
      ['loans', 'Ausleihen'], ['events', 'Veranstaltungen'], ['calendar', 'Kalender'],
    ] as const).map(([key, label]) => <button key={key} aria-pressed={mode === key} onClick={() => {
      setMode(key); setCreating(false); setDetail(undefined); setBookings(undefined); setError('');
    }}>{label}</button>)}</div>
    {creating && mode !== 'calendar' && <BookingEditor key={mode} type={mode === 'loans' ? 'LOAN' : 'EVENT'} root={root} people={people}
      {...(initialAsset && { initialAsset })} onSaved={saved} />}
    {detail && <BookingPanel key={detail.id} root={root} item={detail} people={people} writable={writable} onSaved={saved} onClose={() => setDetail(undefined)} />}
    {mode === 'calendar' ? <MonthCalendar key={calendarVersion} root={root} onSelect={open} /> : <section className="panel">
      <h2>{mode === 'loans' ? 'Ausleihübersicht' : 'Veranstaltungsübersicht'}</h2>
      {!bookings ? <p role="status">Buchungen werden geladen …</p> : bookings.items.length === 0 && <p className="muted">Es gibt hier noch keine Buchungen.</p>}
      <ul className="entry-list">{[...bookings?.items ?? []].sort((a, b) => b.startAt.localeCompare(a.startAt)).map((item) =>
        <li key={item.id}>
          <div><button className="item-link" onClick={() => open(item)}><strong>{item.name}</strong></button>
            <small>{timeLabel(item.startAt)} – {timeLabel(item.endAt)}</small></div>
          <span className="status">{item.overdue ? 'Überfällig' : item.type === 'LOAN' && item.status === 'ACTIVE'
            && new Date(item.endAt).getTime() - Date.now() < 86400_000 ? 'Rückgabe in 24 Stunden' : status[item.status]}</span>
        </li>)}</ul>
      {bookings?.next && <button className="button secondary" onClick={() => {
        void api<BookingRows>(`${root}/${mode}?after=${bookings.next}`)
          .then((rows) => setBookings({ items: [...bookings.items, ...rows.items], next: rows.next }))
          .catch((issue: unknown) => setError(errorMessage(issue)));
      }}>Weitere Buchungen</button>}
    </section>}
  </div>;
}
