import { useEffect, useState } from 'react';
import { ArrowDownUp, Boxes, MapPin, Zap } from 'lucide-react';
import type { Asset, Location, PlacementLocation } from '@stage/shared';
import { api, errorMessage, timeLabel } from './api';
import { ActionForm, field, Notice } from './forms';
import { cachedRead, enqueueWorkflow } from './offline';

export function locationName(items: Location[], current: Location) {
  const names = [current.name];
  const byId = new Map(items.map((item) => [item.id, item]));
  let parent = current.parentId ? byId.get(current.parentId) : undefined;
  while (parent && names.length < items.length) {
    names.unshift(parent.name);
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  return names.join(' / ');
}

export function LocationOptions({ items, skip }: { items: Location[]; skip?: string }) {
  return <>{items.filter(({ id }) => id !== skip).map((item) =>
    <option value={item.id} key={item.id}>{locationName(items, item)}</option>)}</>;
}

export function LocationsPage({ root, items, manage, reload }: {
  root: string; items: Location[]; manage: boolean; reload: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<Location>();
  const [error, setError] = useState('');
  return <section className="panel">
    <h2><MapPin size={19} /> Standorte und Lagerplätze</h2>
    {error && <Notice error>{error}</Notice>}
    {manage && <ActionForm compact key={selected?.id ?? 'new'}
      label={selected ? 'Standort speichern' : 'Standort anlegen'} onAction={async (form) => {
        await api(selected ? `${root}/locations/${selected.id}` : `${root}/locations`, {
          method: selected ? 'PATCH' : 'POST',
          ...(selected && { version: selected.version }),
          body: { name: field(form, 'name'), parentId: field(form, 'parent') || null, notes: field(form, 'notes') },
        });
        setSelected(undefined);
        await reload();
      }}>
        <div className="field-pair">
          <label>Name<input name="name" required maxLength={100} defaultValue={selected?.name} /></label>
          <label>Übergeordneter Standort<select name="parent" defaultValue={selected?.parentId ?? ''}>
            <option value="">Keiner</option><LocationOptions items={items} {...(selected && { skip: selected.id })} />
          </select></label>
        </div>
        <label>Notizen<textarea name="notes" rows={2} maxLength={1000} defaultValue={selected?.notes ?? ''} /></label>
      </ActionForm>}
    {selected && <button className="text-button" onClick={() => setSelected(undefined)}>Bearbeitung abbrechen</button>}
    {items.length === 0 && <p className="muted">Es gibt noch keine Standorte.</p>}
    <ul className="entry-list">{items.map((item) => <li key={item.id}>
      <div><strong>{locationName(items, item)}</strong><small><code>{item.code}</code></small>{item.notes && <small>{item.notes}</small>}</div>
      {manage && <div className="button-row">
        <button className="button secondary" onClick={() => setSelected(item)}>Bearbeiten</button>
        <button className="button secondary" onClick={() => {
          if (!window.confirm('Diesen Standort archivieren?')) return;
          void api(`${root}/locations/${item.id}`, { method: 'DELETE', version: item.version })
            .then(reload).catch((issue: unknown) => setError(errorMessage(issue)));
        }}>Archivieren</button>
      </div>}
    </li>)}</ul>
  </section>;
}

interface StockLine { id: string; createdAt: string; delta: string; balance: string; reason: string }
interface Movement { id: string; createdAt: string; from: { name: string } | null; to: { name: string } | null; note: string | null }
interface CableTest { id: string; testedAt: string; result: keyof typeof cableResults; note: string | null }
interface SetItem { id: string; name: string; inventoryNumber: string; quantity: string; archivedAt: string | null; deletedAt: string | null }
interface Components { stock: StockLine[]; moves: Movement[]; tests: CableTest[]; members: SetItem[]; placement: PlacementLocation }

const cableResults = { PASSED: 'Bestanden', FAILED: 'Nicht bestanden', INCONCLUSIVE: 'Uneindeutig' };

function localDateTime() {
  const date = new Date();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function AssetOperations({ item, root, locations, editable, onChange }: {
  item: Asset; root: string; locations: Location[]; editable: boolean; onChange: (item: Asset, message: string) => Promise<void>;
}) {
  const path = `${root}/assets/${item.id}`;
  const setPath = `${root}/sets/${item.id}/members`;
  const stockItem = item.type === 'QUANTITY' || item.type === 'CONSUMABLE';
  const workspaceId = root.slice('/workspaces/'.length);
  const [data, setData] = useState<Components>();
  const [error, setError] = useState('');
  const [draftMembers, setDraftMembers] = useState<SetItem[]>();
  const [options, setOptions] = useState<Asset[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([
      stockItem ? cachedRead<StockLine[]>(workspaceId, `${path}/stock`, options.signal) : [],
      cachedRead<Movement[]>(workspaceId, `${path}/movements`, options.signal).catch(() => []),
      item.type === 'CABLE' ? cachedRead<CableTest[]>(workspaceId, `${path}/cable-tests`, options.signal) : [],
      item.type === 'SET' ? cachedRead<SetItem[]>(workspaceId, setPath, options.signal) : [],
      cachedRead<PlacementLocation>(workspaceId, `${path}/placement`, options.signal)
        .catch(() => ({ locationId: item.locationId, parent: null })),
    ]).then(([stock, moves, tests, members, placement]) => {
      if (!controller.signal.aborted) setData({ stock, moves, tests, members, placement });
    }).catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [path, setPath, stockItem, item.type, item.version, item.locationId, workspaceId]);

  async function send(action: string, value: Record<string, unknown>, message: string, checkVersion = false) {
    const operationId = crypto.randomUUID();
    try {
      const result = await api<Asset>(`${path}/${action}`, {
        method: 'POST', body: value, operationId, ...(checkVersion && { version: item.version }),
      });
      await onChange(result, message);
    } catch (issue) {
      if (!(issue instanceof TypeError) || (action !== 'move' && action !== 'stock')) throw issue;
      await enqueueWorkflow(workspaceId, {
        operationId, entityId: item.id, action: action === 'move' ? 'asset.move' : 'asset.stock',
        ...(checkVersion && { baseVersion: item.version }), payload: value,
      });
      await onChange(item, 'Vorgang lokal erfasst. Er wird beim Synchronisieren serverseitig geprüft.');
    }
  }

  if (error) return <Notice error>{error}</Notice>;
  if (!data) return <p className="muted" role="status">Arbeitsabläufe werden geladen …</p>;
  const selectedLocation = locations.find(({ id }) => id === data.placement.locationId);

  return <>
    <details className="editor-group"><summary><MapPin size={15} /> Standort und Bewegungen</summary>
      <p>Aktueller Standort <strong>{selectedLocation ? locationName(locations, selectedLocation) : 'Ohne Standort'}</strong></p>
      {data.placement.parent && <p>Übergeordnet <strong>{data.placement.parent.name}</strong> <code>{data.placement.parent.inventoryNumber}</code></p>}
      {editable && !data.placement.parent && <ActionForm key={item.version} compact label="Umlagern" onAction={(form) => send('move',
        { locationId: field(form, 'location') || null, note: field(form, 'note') }, 'Gegenstand umgelagert.', true)}>
        <label>Ziel<select name="location" defaultValue={item.locationId ?? ''}>
          <option value="">Ohne Standort</option><LocationOptions items={locations} />
        </select></label>
        <label>Notiz<input name="note" maxLength={1000} /></label>
      </ActionForm>}
      {!!data.moves.length && <ul className="entry-list">{data.moves.map((entry) => <li key={entry.id}>
        <div><strong>{entry.from?.name ?? 'Ohne Standort'} → {entry.to?.name ?? 'Ohne Standort'}</strong>
          {entry.note && <small>{entry.note}</small>}</div><time>{timeLabel(entry.createdAt)}</time>
      </li>)}</ul>}
    </details>
    {stockItem && <details className="editor-group" open><summary><ArrowDownUp size={15} /> Bestandsjournal</summary>
      <p>Bestand <strong>{item.quantity} {item.unit}</strong></p>
      {editable && <ActionForm key={item.version} compact label="Bestandsänderung buchen" onAction={(form) => send('stock', {
        delta: field(form, 'delta').trim().replace(',', '.'), reason: field(form, 'reason'),
      }, 'Bestandsänderung gebucht.')}>
        <div className="field-pair">
          <label>Mengenänderung<input name="delta" inputMode="decimal" placeholder="− für Entnahme" required maxLength={20} /></label>
          <label>Grund<input name="reason" maxLength={200} required /></label>
        </div>
      </ActionForm>}
      <ul className="entry-list">{data.stock.map((entry) => <li key={entry.id}>
        <div><strong>{Number(entry.delta) > 0 ? '+' : ''}{entry.delta} {item.unit}</strong><small>{entry.reason} · Bestand {entry.balance}</small></div>
        <time>{timeLabel(entry.createdAt)}</time>
      </li>)}</ul>
    </details>}
    {item.type === 'CABLE' && <details className="editor-group"><summary><Zap size={15} /> Kabelprüfung</summary>
      {item.lastCableTest && <p>Letzte Prüfung {timeLabel(item.lastCableTest)}</p>}
      {editable && <ActionForm key={item.version} compact label="Kabelprüfung erfassen" onAction={(form) => send('cable-tests', {
        result: field(form, 'result'), testedAt: new Date(field(form, 'testedAt')).toISOString(), note: field(form, 'note'),
      }, 'Kabelprüfung erfasst.')}>
        <div className="field-pair">
          <label>Zeitpunkt<input name="testedAt" type="datetime-local" defaultValue={localDateTime()} required /></label>
          <label>Ergebnis<select name="result">{Object.entries(cableResults).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
        </div>
        <label>Notiz<input name="note" maxLength={1000} /></label>
      </ActionForm>}
      <ul className="entry-list">{data.tests.map((entry) => <li key={entry.id}>
        <div><strong>{cableResults[entry.result]}</strong>{entry.note && <small>{entry.note}</small>}</div><time>{timeLabel(entry.testedAt)}</time>
      </li>)}</ul>
    </details>}
    {item.type === 'SET' && <details className="editor-group" open><summary><Boxes size={15} /> Set-Inhalt</summary>
      {!draftMembers ? <>
        <ul className="entry-list">{data.members.map((member) => <li key={member.id}>
          <div><strong>{member.name}</strong><small>{member.inventoryNumber}{member.deletedAt || member.archivedAt ? ' · Nicht aktiv' : ''}</small></div>
          <span>{member.quantity}</span>
        </li>)}</ul>
        {!data.members.length && <p className="muted">Dieses Set ist leer.</p>}
        {editable && <button className="button secondary" onClick={() => setDraftMembers(data.members)}>Set bearbeiten</button>}
      </> : <>
        <ActionForm compact label="Gegenstände suchen" onAction={async (form) => {
          const result = await api<{ items: Asset[] }>(`${root}/assets?limit=30&q=${encodeURIComponent(field(form, 'search'))}`);
          setOptions(result.items.filter((option) => option.id !== item.id && !draftMembers.some((member) => member.id === option.id)));
        }}><label>Name oder Inventarnummer<input name="search" required maxLength={100} /></label></ActionForm>
        <ul className="entry-list">{options.map((option) => <li key={option.id}>
          <span>{option.name} <code>{option.inventoryNumber}</code></span>
          <button className="button secondary" onClick={() => {
            setDraftMembers([...draftMembers, { ...option, quantity: '1' }]);
            setOptions(options.filter(({ id }) => id !== option.id));
          }}>Hinzufügen</button>
        </li>)}</ul>
        <ActionForm compact label="Set speichern" onAction={async () => {
          const updated = await api<Asset>(setPath, { method: 'PUT', version: item.version, body: {
            members: draftMembers.map((member) => ({ assetId: member.id, quantity: member.quantity.replace(',', '.') })),
          } });
          setOptions([]);
          setDraftMembers(undefined);
          await onChange(updated, 'Set-Inhalt gespeichert.');
        }}>
          {draftMembers.map((member) => <div key={member.id} className="field-pair">
            <label>{member.name}<input inputMode="decimal" value={member.quantity} required
              onChange={(event) => setDraftMembers(draftMembers.map((entry) => entry.id === member.id ? { ...entry, quantity: event.target.value } : entry))} /></label>
            <button type="button" className="button secondary" onClick={() => setDraftMembers(draftMembers.filter(({ id }) => id !== member.id))}>Entfernen</button>
          </div>)}
        </ActionForm>
        <button className="text-button" onClick={() => { setDraftMembers(undefined); setOptions([]); }}>Abbrechen</button>
      </>}
    </details>}
  </>;
}
