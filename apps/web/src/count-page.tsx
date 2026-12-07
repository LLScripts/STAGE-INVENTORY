import { useEffect, useRef, useState } from 'react';
import { ClipboardCheck, FileDown, Plus, ScanLine } from 'lucide-react';
import { conditions } from '@stage/shared';
import type { Location } from '@stage/shared';
import { api, errorMessage, timeLabel } from './api';
import type { Workspace } from './api';
import { ActionForm, field, Notice } from './forms';
import { cachedRead, enqueueWorkflow } from './offline';
import { locationName, LocationOptions } from './stock-page';

interface Count {
  id: string; name: string; scope: { id: string; name: string }[]; startedAt: string; closedAt: string | null; version: string;
}
interface CountDetails extends Count {
  expected: number;
  discrepancies: { id: string; code: string; outcome: string; createdAt: string }[];
}
interface CountRow {
  id: string; inventoryNumber: string; name: string; expectedQty: string; actualQty: string; expectedLocationName: string | null;
  actualLocationId: string | null; condition: keyof typeof conditions | null; result: string; version: string;
}
interface Cursor<T> { items: T[]; next: string | null }
const results: Record<string, string> = {
  COUNTED: 'Erfasst', OK: 'Vollständig', MISSING: 'Fehlt', EXTRA: 'Mehrbestand', WRONG_LOCATION: 'Falsch platziert',
  UNKNOWN: 'Unbekannter Code', OUTSIDE_SCOPE: 'Außerhalb des Inventurbereichs', DUPLICATE: 'Doppelter Scan',
};

export function CountPage({ workspace }: { workspace: Workspace }) {
  const root = `/workspaces/${workspace.id}`;
  const base = `${root}/inventories`;
  const writable = workspace.permissions.includes('inventory.write');
  const [inventory, setInventory] = useState<Cursor<Count>>();
  const [locations, setLocations] = useState<Location[]>([]);
  const [active, setActive] = useState<CountDetails>();
  const [rows, setRows] = useState<Cursor<CountRow>>();
  const [newCount, setNewCount] = useState(false);
  const [selected, setSelected] = useState<CountRow>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [code, setCode] = useState('');
  const relocation = useRef<HTMLInputElement>(null);
  const startKey = useRef(crypto.randomUUID());
  const scanKey = useRef<{ key: string; input: string }>(null);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([cachedRead<Cursor<Count>>(workspace.id, base, options.signal), cachedRead<Location[]>(workspace.id, `${root}/locations`, options.signal)])
      .then(([counts, places]) => { if (!controller.signal.aborted) { setInventory(counts); setLocations(places); } })
      .catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [base, root, workspace.id]);

  async function load(id: string) {
    const [details, snapshot] = await Promise.all([
      cachedRead<CountDetails>(workspace.id, `${base}/${id}`), cachedRead<Cursor<CountRow>>(workspace.id, `${base}/${id}/items`),
    ]);
    setActive(details);
    setRows(snapshot);
    setSelected(undefined);
  }

  return <div className="page-stack">
    <div className="page-toolbar">
      <div className="page-heading"><h1>Inventuren</h1><p>{workspace.name}</p></div>
      {writable && <button className="button primary" onClick={() => {
        startKey.current = crypto.randomUUID(); setActive(undefined); setNewCount(true); setNotice('');
      }}><Plus size={18} /> Inventur starten</button>}
    </div>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    {newCount && <section className="panel"><h2><ClipboardCheck size={18} /> Inventur vorbereiten</h2>
      <ActionForm compact label="Sollbestand erfassen" onAction={async (form) => {
        const created = await api<Count>(base, { method: 'POST', operationId: startKey.current,
          body: { name: field(form, 'name'), locationIds: form.getAll('location') } });
        setNewCount(false);
        setInventory(await api<Cursor<Count>>(base));
        await load(created.id);
      }}>
        <label>Bezeichnung<input name="name" required maxLength={100} /></label>
        {locations.length > 0 && <div className="check-list">
          <p>Wähle die Standorte für den Sollbestand. Ohne Auswahl umfasst die Inventur den ganzen Bereich.</p>
          {locations.map((location) => <label className="checkbox" key={location.id}>
            <input name="location" type="checkbox" value={location.id} />{locationName(locations, location)}
          </label>)}
        </div>}
      </ActionForm>
      <button className="text-button" onClick={() => setNewCount(false)}>Abbrechen</button>
    </section>}
    {active && <section className="panel">
      <div className="page-toolbar"><div><h2>{active.name}</h2><p className="muted">{active.closedAt ? 'Abgeschlossen' : 'Offen'} · Sollbestand {active.expected} Positionen</p></div>
        <button className="button secondary" onClick={() => { setActive(undefined); setNotice(''); }}>Schließen</button></div>
      {active.scope.length > 0 && <p>Inventurbereiche {active.scope.map((location) => location.name).join(', ')}</p>}
      <div className="button-row">
        {(['csv', 'pdf'] as const).map((format) => <a className="button secondary" key={format}
          href={`/api/v1${base}/${active.id}/report?format=${format}`} download><FileDown size={16} /> {format.toUpperCase()}-Bericht</a>)}
      </div>
      {!active.closedAt && writable && <div className="editor-group">
        <h2><ScanLine size={18} /> Inventur-Scan</h2>
        <ActionForm compact key={active.id} label="Scan speichern" onAction={async (form) => {
          const location = field(form, 'location');
          const body = {
            code: field(form, 'code'), quantity: field(form, 'quantity').replace(',', '.'),
            ...(field(form, 'condition') && { condition: field(form, 'condition') }),
            ...(location && { locationId: location === 'none' ? null : location }),
          };
          const input = JSON.stringify(body);
          if (scanKey.current?.input !== input) scanKey.current = { input, key: crypto.randomUUID() };
          const operationId = scanKey.current.key;
          try {
            const scan = await api<{ result: string; item: CountRow | null }>(`${base}/${active.id}/scan`, {
              method: 'POST', operationId, body,
            });
            setNotice(`${results[scan.result] ?? 'Scan verarbeitet'} · ${scan.item?.name ?? body.code}`);
            await load(active.id);
          } catch (issue) {
            if (!(issue instanceof TypeError)) throw issue;
            await enqueueWorkflow(workspace.id, { operationId, entityId: active.id, action: 'inventory.scan', payload: body });
            setNotice('Scan lokal erfasst. Der Istbestand wird beim Synchronisieren geprüft.');
          }
          scanKey.current = null;
          setCode('');
          requestAnimationFrame(() => relocation.current?.focus());
        }}>
          <div className="field-pair">
            <label>Inventarnummer<input ref={relocation} name="code" autoComplete="off" maxLength={200} required value={code}
              onChange={(event) => setCode(event.target.value)} /></label>
            <label>Menge<input name="quantity" inputMode="decimal" defaultValue="1" required maxLength={19} /></label>
            <label>Ist-Standort<select name="location">
              <option value="">Standort ungeprüft</option><option value="none">Ohne Standort</option>
              <LocationOptions items={locations} />
            </select></label>
            <label>Zustand<select name="condition">
              <option value="">Keine Angabe</option>
              {Object.entries(conditions).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
            </select></label>
          </div>
        </ActionForm>
      </div>}
      {rows && <div className="table-scroll"><table className="content-table">
        <thead><tr><th>Gegenstand</th><th>Soll-Standort</th><th>Soll</th><th>Ist</th><th>Ergebnis</th>{!active.closedAt && writable && <th>Aktion</th>}</tr></thead>
        <tbody>{rows.items.map((row) => <tr key={row.id}>
          <td>{row.name} <code>{row.inventoryNumber}</code></td><td>{row.expectedLocationName ?? '–'}</td>
          <td>{row.expectedQty}</td><td>{row.actualQty}</td><td>{results[row.result]}</td>
          {!active.closedAt && writable && <td><button className="button secondary" onClick={() => setSelected(row)}>Korrigieren</button></td>}
        </tr>)}</tbody>
      </table></div>}
      {rows?.next && <button className="button secondary" onClick={() => {
        void api<Cursor<CountRow>>(`${base}/${active.id}/items?after=${rows.next}`)
          .then((result) => setRows({ items: [...rows.items, ...result.items], next: result.next }))
          .catch((issue: unknown) => setError(errorMessage(issue)));
      }}>Weitere Positionen</button>}
      {selected && !active.closedAt && <ActionForm key={selected.id} compact label="Istwert korrigieren" onAction={async (form) => {
        const location = field(form, 'location');
        await api(`${base}/${active.id}/items/${selected.id}`, {
          method: 'PATCH', version: selected.version,
          body: {
            actualQty: field(form, 'actualQty').replace(',', '.'), condition: field(form, 'condition') || null,
            ...(location && { locationId: location === 'none' ? null : location }),
          },
        });
        await load(active.id);
      }}>
        <strong>{selected.name}</strong>
        <div className="field-pair">
          <label>Istmenge<input name="actualQty" inputMode="decimal" required defaultValue={selected.actualQty} /></label>
          <label>Ist-Standort<select name="location" defaultValue={selected.actualLocationId ?? ''}>
            <option value="">Unverändert</option><option value="none">Ohne Standort</option><LocationOptions items={locations} />
          </select></label>
          <label>Zustand<select name="condition" defaultValue={selected.condition ?? ''}>
            <option value="">Keine Angabe</option>
            {Object.entries(conditions).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
          </select></label>
        </div>
      </ActionForm>}
      {active.discrepancies.length > 0 && <details className="editor-group"><summary>Unbekannte, abweichende und doppelte Scans</summary>
        <ul className="entry-list">{active.discrepancies.map((scan) => <li key={scan.id}>
          <div><code>{scan.code}</code><small>{results[scan.outcome]}</small></div><time>{timeLabel(scan.createdAt)}</time>
        </li>)}</ul>
      </details>}
      {!active.closedAt && writable && <div><button className="button primary" onClick={() => {
        if (!window.confirm('Inventur mit den erfassten Istwerten und verbleibenden Abweichungen abschließen?')) return;
        void api(`${base}/${active.id}/close`, { method: 'POST', version: active.version, body: { confirm: true } })
          .then(async () => { await load(active.id); setInventory(await api<Cursor<Count>>(base)); setNotice('Inventur abgeschlossen.'); })
          .catch((issue: unknown) => setError(errorMessage(issue)));
      }}>Inventur abschließen</button></div>}
    </section>}
    <section className="panel"><h2>Inventurübersicht</h2>
      {!inventory ? <p role="status">Inventuren werden geladen …</p> : inventory.items.length === 0 && <p className="muted">Es gibt noch keine Inventuren.</p>}
      <ul className="entry-list">{inventory?.items.map((item) => <li key={item.id}>
        <div><button className="item-link" onClick={() => {
          setNewCount(false); setNotice('');
          void load(item.id).catch((issue: unknown) => setError(errorMessage(issue)));
        }}><strong>{item.name}</strong></button><small>{timeLabel(item.startedAt)}</small></div>
        <span className="status">{item.closedAt ? 'Abgeschlossen' : 'Offen'}</span>
      </li>)}</ul>
      {inventory?.next && <button className="button secondary" onClick={() => {
        void api<Cursor<Count>>(`${base}?after=${inventory.next}`).then((result) =>
          setInventory({ items: [...inventory.items, ...result.items], next: result.next }))
          .catch((issue: unknown) => setError(errorMessage(issue)));
      }}>Weitere Inventuren</button>}
    </section>
  </div>;
}
