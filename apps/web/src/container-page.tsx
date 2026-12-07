import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Box, PackageCheck, Printer, Server, X } from 'lucide-react';
import type { Asset, ContainerContents, PlacementItem, RackFace } from '@stage/shared';
import { api, errorMessage, timeLabel } from './api';
import { ActionForm, field, Notice } from './forms';

type Side = 'FRONT' | 'REAR';
const sides = { FRONT: 'Vorderseite', REAR: 'Rückseite', BOTH: 'Beide Seiten' };
const resultLabels: Record<string, string> = { OK: 'Vollständig', MISSING: 'Fehlt', EXTRA: 'Zu viel', UNEXPECTED: 'Unerwartet' };
interface Check {
  complete: boolean;
  rows: { code: string; name: string | null; expected: string; actual: string; result: string }[];
}

function ContentTable({ items, rack }: { items: PlacementItem[]; rack: boolean }) {
  if (!items.length) return <p className="muted">Der Container ist leer.</p>;
  return <div className="table-scroll"><table className="content-table">
    <thead><tr><th>Gegenstand</th><th>Inventarnummer</th><th>Menge</th>{rack && <><th>Seite</th><th>HE</th></>}</tr></thead>
    <tbody>{items.map((entry) => <tr key={entry.assetId}>
      <td>{entry.name}</td><td><code>{entry.inventoryNumber}</code></td><td>{entry.quantity}</td>
      {rack && <><td>{entry.face ? sides[entry.face] : '–'}</td><td>{entry.startU}–{(entry.startU ?? 1) + (entry.heightU ?? 1) - 1}</td></>}
    </tr>)}</tbody>
  </table></div>;
}

function CaseCheck({ root }: { root: string }) {
  const [lines, setLines] = useState<{ code: string; quantity: string }[]>([]);
  const [result, setResult] = useState<Check>();
  return <details className="editor-group"><summary><PackageCheck size={16} /> Vollständigkeit prüfen</summary>
    <ActionForm compact label="Scan hinzufügen" onAction={(form) => {
      setLines([...lines, { code: field(form, 'code').trim(), quantity: field(form, 'quantity').replace(',', '.') }]);
      setResult(undefined);
      return Promise.resolve();
    }}>
      <div className="field-pair">
        <label>Inventarnummer<input name="code" autoComplete="off" maxLength={200} required key={lines.length} /></label>
        <label>Menge<input name="quantity" inputMode="decimal" defaultValue="1" required maxLength={19} /></label>
      </div>
    </ActionForm>
    <ul className="entry-list">{lines.map(({ code, quantity }, index) => <li key={`${code}-${index}`}>
      <span><code>{code}</code> · {quantity}</span>
      <button className="button secondary" onClick={() => { setLines(lines.filter((_, position) => position !== index)); setResult(undefined); }}>Entfernen</button>
    </li>)}</ul>
    <ActionForm compact label="Soll und Ist vergleichen" onAction={async () => {
      setResult(await api<Check>(`${root}/check`, { method: 'POST', body: { scans: lines } }));
    }}><p className="muted">{lines.length} {lines.length === 1 ? 'Scan' : 'Scans'} erfasst</p></ActionForm>
    {result && <>
      <Notice>{result.complete ? 'Der Inhalt ist vollständig.' : 'Beim Abgleich wurden Abweichungen gefunden.'}</Notice>
      <ul className="entry-list">{result.rows.map((row) => <li key={row.code}>
        <div><strong>{row.name ?? row.code}</strong><small>Soll {row.expected} · Ist {row.actual}</small></div>
        <span>{resultLabels[row.result]}</span>
      </li>)}</ul>
    </>}
  </details>;
}

export function ContainerPanel({ item, root, editable, reload }: {
  item: Asset; root: string; editable: boolean; reload: () => Promise<void>;
}) {
  const rack = item.type === 'RACK';
  const base = `${root}/${rack ? 'racks' : 'containers'}/${item.id}`;
  const path = `${base}/${rack ? 'slots' : 'contents'}`;
  const [contents, setContents] = useState<ContainerContents>();
  const [draft, setDraft] = useState<PlacementItem[]>();
  const [unitCount, setUnitCount] = useState(1);
  const [side, setSide] = useState<Side>('FRONT');
  const [choices, setChoices] = useState<Asset[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void api<ContainerContents>(path, { signal: controller.signal }).then((view) => {
      if (!controller.signal.aborted) setContents(view);
    }).catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [path, item.version]);

  if (error) return <Notice error>{error}</Notice>;
  if (!contents) return <p className="muted" role="status">Containerinhalt wird geladen …</p>;
  const items = draft ?? contents.items;
  const displayUnits = draft ? unitCount : contents.unitCount;
  const searchResults = choices.filter((choice) => !items.some((entry) => entry.assetId === choice.id));

  function change(id: string, values: Partial<PlacementItem>) {
    if (draft) setDraft(draft.map((entry) => entry.assetId === id ? { ...entry, ...values } : entry));
  }

  function add(candidate: Asset, startU = 1) {
    if (!draft || draft.some((entry) => entry.assetId === candidate.id)) return;
    setDraft([...draft, {
      assetId: candidate.id, inventoryNumber: candidate.inventoryNumber, name: candidate.name,
      type: candidate.type, quantity: '1', face: rack ? side : null, startU: rack ? startU : null, heightU: rack ? 1 : null,
    }]);
  }

  function drop(id: string, startU: number) {
    if (!draft) return;
    const existing = draft.find((entry) => entry.assetId === id);
    if (existing) change(id, { startU, face: existing.face === 'BOTH' ? 'BOTH' : side });
    else {
      const candidate = searchResults.find((entry) => entry.id === id);
      if (candidate) add(candidate, startU);
    }
  }

  const printReport = createPortal(<article className="container-print">
    <h1>{item.name}</h1>
    <p>{item.inventoryNumber} {rack && contents.unitCount ? ` · ${contents.unitCount} HE` : ''}</p>
    <p>Stand {timeLabel(contents.revisionAt)} · Revision {contents.version}</p>
    <ContentTable items={contents.items} rack={rack} />
  </article>, document.body);

  return <section className="container-section" aria-label={rack ? 'Rackbelegung' : 'Case-Inhalt'}>
    <div className="page-toolbar">
      <h2>{rack ? <Server size={19} /> : <Box size={19} />}{rack ? 'Rackbelegung' : 'Case-Inhalt'}</h2>
      <div className="button-row">
        {editable && !draft && <button className="button primary" onClick={() => {
          setUnitCount(contents.unitCount ?? 12);
          setDraft(contents.items);
        }}>{rack ? 'Rack bearbeiten' : 'Inhalt bearbeiten'}</button>}
        <button className="button secondary" onClick={() => window.print()}><Printer size={16} /> Inhaltsverzeichnis drucken</button>
      </div>
    </div>
    {rack && <>
      <div className="rack-stats">
        <span><strong>{contents.unitCount ?? '–'}</strong> HE</span>
        <span><strong>{contents.weight.subtotal} kg</strong>{contents.weight.unknown > 0 && ` · ${contents.weight.unknown} unbekannt`}</span>
        <span><strong>{contents.power.subtotal} W</strong>{contents.power.unknown > 0 && ` · ${contents.power.unknown} unbekannt`}</span>
      </div>
      {draft && <label>Höheneinheiten<input type="number" min={1} max={100} value={unitCount} onChange={(event) => {
        const value = Number(event.target.value);
        if (Number.isInteger(value) && value >= 1 && value <= 100) setUnitCount(value);
      }} /></label>}
      <div className="segmented" aria-label="Rackseite">{(['FRONT', 'REAR'] as const).map((value) =>
        <button key={value} aria-pressed={side === value} onClick={() => setSide(value)}>{sides[value]}</button>)}</div>
      {!displayUnits ? <p className="muted">Für dieses Rack wurden noch keine HE festgelegt.</p> : <ol className="rack-units">
        {Array.from({ length: displayUnits }, (_, index) => displayUnits - index).map((unit) => {
          const occupied = items.find((entry) => (entry.face === side || entry.face === 'BOTH')
            && entry.startU !== null && entry.heightU !== null && unit >= entry.startU && unit < entry.startU + entry.heightU);
          return <li key={unit} data-occupied={Boolean(occupied)} onDragOver={(event) => { if (draft) event.preventDefault(); }}
            onDrop={(event) => { event.preventDefault(); drop(event.dataTransfer.getData('text/plain'), unit); }}>
            <code>{String(unit).padStart(2, '0')}</code>
            <span draggable={Boolean(draft && occupied)} onDragStart={(event) => {
              if (occupied) event.dataTransfer.setData('text/plain', occupied.assetId);
            }}>{occupied?.name ?? 'Frei'}</span>
          </li>;
        })}
      </ol>}
    </>}
    {draft ? <>
      <ActionForm compact label="Gegenstände suchen" onAction={async (form) => {
        const result = await api<{ items: Asset[] }>(`${root}/assets?limit=30&q=${encodeURIComponent(field(form, 'search'))}`);
        setChoices(result.items.filter((candidate) => candidate.id !== item.id && (!rack || !['QUANTITY', 'CONSUMABLE'].includes(candidate.type))));
      }}><label>Name oder Inventarnummer<input name="search" maxLength={100} required /></label></ActionForm>
      <ul className="entry-list">{searchResults.map((choice) => <li key={choice.id} draggable={rack}
        onDragStart={(event) => event.dataTransfer.setData('text/plain', choice.id)}>
        <span>{choice.name} <code>{choice.inventoryNumber}</code></span>
        <button className="button secondary" onClick={() => add(choice)}>Hinzufügen</button>
      </li>)}</ul>
      <ActionForm compact label="Belegung speichern" onAction={async () => {
        const body = rack ? { unitCount, slots: draft.map(({ assetId, face, startU, heightU }) => ({ assetId, face, startU, heightU })) }
          : { items: draft.map(({ assetId, quantity }) => ({ assetId, quantity: quantity.replace(',', '.') })) };
        const saved = await api<ContainerContents>(path, { method: 'PUT', body, version: contents.version });
        setDraft(undefined);
        setChoices([]);
        setContents(saved);
        await reload();
      }}>
        {draft.map((entry) => <div className="placement-editor" key={entry.assetId}>
          <div><strong>{entry.name}</strong><small>{entry.inventoryNumber}</small></div>
          {rack ? <>
            <label>Seite<select value={entry.face ?? side} onChange={(event) => change(entry.assetId, { face: event.target.value as RackFace })}>
              {Object.entries(sides).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
            </select></label>
            <label>Start-HE<input type="number" min={1} max={unitCount} required value={entry.startU ?? ''}
              onChange={(event) => change(entry.assetId, { startU: event.target.valueAsNumber || null })} /></label>
            <label>Höhe (HE)<input type="number" min={1} max={unitCount} required value={entry.heightU ?? ''}
              onChange={(event) => change(entry.assetId, { heightU: event.target.valueAsNumber || null })} /></label>
          </> : <label>Menge<input inputMode="decimal" required value={entry.quantity} onChange={(event) => change(entry.assetId, { quantity: event.target.value })} /></label>}
          <button type="button" className="icon-button" aria-label={`${entry.name} entfernen`} onClick={() => setDraft(draft.filter((value) => value.assetId !== entry.assetId))}><X size={17} /></button>
        </div>)}
      </ActionForm>
      <button className="text-button" onClick={() => { setDraft(undefined); setChoices([]); }}>Bearbeitung abbrechen</button>
    </> : <ContentTable items={contents.items} rack={rack} />}
    {!rack && !draft && <CaseCheck root={base} />}
    {printReport}
  </section>;
}
