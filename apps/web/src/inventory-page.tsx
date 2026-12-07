import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, Box, ChevronDown, ChevronLeft, ChevronRight, Copy, FileSpreadsheet, Heart, ListPlus, MapPin, Plus, Search, Settings2, X } from 'lucide-react';
import { assetDetails, assetTypes, availability, conditions, inventoryColumns } from '@stage/shared';
import type { Asset, AssetFile, AssetInput, DetailKey, InventoryColumn, Location, UiPreferences } from '@stage/shared';
import { api, errorMessage, timeLabel } from './api';
import type { Workspace } from './api';
import { AssetEditor, CategoryOptions } from './asset-editor';
import type { Catalog, Template } from './asset-editor';
import { CatalogPage } from './catalog-page';
import { ContainerPanel } from './container-page';
import { ExchangePage } from './exchange-page';
import { ActionForm, field, Notice } from './forms';
import { PublicLink } from './label-page';
import { cachedRead, enqueueAsset, enqueueWorkflow, workspaceAssets } from './offline';
import { BarcodeList } from './scanner-page';
import { AssetOperations, LocationOptions, LocationsPage } from './stock-page';

type View = 'active' | 'archive' | 'trash';
interface Result { items: Asset[]; next: string | null }
interface History { id: string; action: string; createdAt: string }
interface BulkPreview { rows: { row: number; name: string; prefix: string | null; error: string | null }[]; preview: string | null }
const columns: Record<InventoryColumn, string> = { inventoryNumber: 'Inventarnummer', type: 'Typ', category: 'Kategorie',
  status: 'Verfügbarkeit', manufacturer: 'Hersteller', location: 'Standort', quantity: 'Menge', condition: 'Zustand' };
const normalColumns: InventoryColumn[] = ['inventoryNumber', 'type', 'category', 'status'];

function BulkEntry({ base, onComplete }: { base: string; onComplete: (count: number) => Promise<void> }) {
  const [preview, setPreview] = useState<{ rows: AssetInput[]; proof: BulkPreview; key: string }>();
  return <section className="panel">
    <h2><ListPlus size={19} /> Massenerfassung</h2>
    <ActionForm compact label="Vorschau prüfen" onAction={async (form) => {
      const type = field(form, 'type') as AssetInput['type'];
      const rows = field(form, 'names').split('\n').map((name) => name.trim()).filter(Boolean).map((name) => ({ name, type }));
      setPreview({ rows, proof: await api(`${base}/bulk/preview`, { method: 'POST', body: { rows } }), key: crypto.randomUUID() });
    }}>
      <label>Typ<select name="type">{Object.entries(assetTypes).map(([key, value]) => <option value={key} key={key}>{value.label}</option>)}</select></label>
      <label>Bezeichnungen, eine pro Zeile<textarea name="names" rows={7} maxLength={15150} required onChange={() => setPreview(undefined)} /></label>
    </ActionForm>
    {preview && <ul className="entry-list">{preview.proof.rows.map((row) => <li key={row.row}>
      <strong>{row.name}</strong><span>{row.error ?? row.prefix}</span>
    </li>)}</ul>}
    {preview?.proof.preview && <ActionForm compact label={`${preview.rows.length} Gegenstände speichern`} onAction={async () => {
      const result = await api<{ items: { id: string }[] }>(`${base}/bulk`, {
        method: 'POST', operationId: preview.key, body: { rows: preview.rows, preview: preview.proof.preview },
      });
      setPreview(undefined);
      await onComplete(result.items.length);
    }}><p>Die geprüften Zeilen werden gemeinsam gespeichert.</p></ActionForm>}
  </section>;
}

function AssetDetail({ item, catalog, base, root, workspaceId, locations, writable, manage, onChange, onClose, onLabel }: {
  item: Asset; catalog: Catalog; base: string; root: string; workspaceId: string; locations: Location[]; writable: boolean; manage: boolean;
  onChange: (item?: Asset, message?: string) => Promise<void>; onClose: () => void; onLabel: (asset: Asset) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [files, setFiles] = useState<AssetFile[]>([]);
  const [history, setHistory] = useState<History[]>([]);
  const [error, setError] = useState('');
  const operation = useRef<{ signature: string; key: string }>(null);
  const fileOperation = useRef<{ signature: string; key: string }>(null);
  const [fileKind, setFileKind] = useState('PHOTO');
  const [fileNotice, setFileNotice] = useState('');
  const [favorite, setFavorite] = useState(false);
  const path = `${base}/${item.id}`;
  const editable = writable && !item.archivedAt && !item.deletedAt;
  const temporary = item.version === '0';
  useEffect(() => {
    if (temporary || item.deletedAt) return;
    const controller = new AbortController();
    void cachedRead<{ favorite: boolean }>(workspaceId, `${path}/favorite`, controller.signal).then((entry) => setFavorite(entry.favorite))
      .catch(() => undefined);
    if (navigator.onLine) void api(`${path}/recent`, { method: 'POST', signal: controller.signal }).catch(() => undefined);
    return () => controller.abort();
  }, [path, temporary, item.deletedAt, workspaceId]);
  const refreshFiles = async () => setFiles(await api<AssetFile[]>(`${path}/files`));
  useEffect(() => {
    if (item.deletedAt || temporary) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([
      cachedRead<AssetFile[]>(workspaceId, `${path}/files`, options.signal),
      cachedRead<{ items: History[] }>(workspaceId, `${path}/history`, options.signal),
    ]).then(([attachments, timeline]) => { setFiles(attachments); setHistory(timeline.items); })
      .catch((issue: unknown) => { if (!controller.signal.aborted && navigator.onLine) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [path, item.version, item.deletedAt, temporary, workspaceId]);

  function changeState(action: 'archive' | 'restore' | 'trash', prompt: string, message: string) {
    if (!window.confirm(prompt)) return;
    void api<Asset>(`${path}/${action}`, { method: 'POST', version: item.version })
      .then(() => onChange(undefined, message)).catch((issue: unknown) => setError(errorMessage(issue)));
  }
  function duplicate() {
    void api<Asset>(`${path}/duplicate`, { method: 'POST', operationId: crypto.randomUUID(), body: {} })
      .then((copy) => onChange(copy, 'Gegenstand dupliziert.')).catch((issue: unknown) => setError(errorMessage(issue)));
  }
  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      const input = event.target instanceof Element && Boolean(event.target.closest('input, textarea, select, [contenteditable="true"]'));
      const control = event.ctrlKey || event.metaKey;
      if (event.key === 'Escape' && !input) { event.preventDefault(); if (editing) setEditing(false); else onClose(); }
      if (input || event.altKey || event.defaultPrevented) return;
      if (event.key === 'F2' && editable) { event.preventDefault(); setEditing(true); }
      if (control && event.key.toLowerCase() === 'd' && !temporary && editable) { event.preventDefault(); duplicate(); }
      if (control && event.key.toLowerCase() === 'p' && !temporary && !item.deletedAt && !item.archivedAt) {
        event.preventDefault(); onLabel(item);
      }
      if (event.key === 'Delete' && manage && !temporary && !item.archivedAt && !item.deletedAt) {
        event.preventDefault(); changeState('archive', 'Diesen Gegenstand archivieren?', 'Gegenstand archiviert.');
      }
    }
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  });

  return <section className="panel detail-panel" aria-label="Gegenstand">
    <div className="page-toolbar">
      <div><code className="item-number">{item.inventoryNumber}</code><h2>{item.name}</h2></div>
      <button className="icon-button" onClick={onClose} aria-label="Details schließen"><X size={20} /></button>
    </div>
    {error && <Notice error>{error}</Notice>}
    <div className="button-row">
      {editable && <button className="button primary" onClick={() => setEditing(!editing)}>{editing ? 'Bearbeitung abbrechen' : 'Bearbeiten'}</button>}
      {!temporary && !item.deletedAt && !item.archivedAt && <button className="button secondary" onClick={() => onLabel(item)}>Etikett erstellen</button>}
      {!temporary && !item.deletedAt && <button className="button secondary" aria-pressed={favorite} onClick={() => {
        void api<{ favorite: boolean }>(`${path}/favorite`, { method: 'PUT', body: { favorite: !favorite } }).then((result) => setFavorite(result.favorite))
          .catch((issue: unknown) => setError(errorMessage(issue)));
      }}><Heart size={16} /> {favorite ? 'Favorit entfernen' : 'Favorit hinzufügen'}</button>}
      {editable && !temporary && <button className="button secondary" onClick={duplicate}><Copy size={16} /> Duplizieren</button>}
      {manage && !temporary && !item.archivedAt && !item.deletedAt && <button className="button secondary" onClick={() => changeState('archive',
        'Diesen Gegenstand archivieren?', 'Gegenstand archiviert.')}>Archivieren</button>}
      {manage && (item.archivedAt || item.deletedAt) && <button className="button secondary" onClick={() => changeState('restore',
        'Diesen Gegenstand wiederherstellen?', 'Gegenstand wiederhergestellt.')}>Wiederherstellen</button>}
      {manage && !temporary && !item.deletedAt && <button className="button secondary" onClick={() => changeState('trash',
        'Diesen Gegenstand in den Papierkorb verschieben?', 'Gegenstand in den Papierkorb verschoben.')}>In den Papierkorb</button>}
    </div>
    {editing && editable ? <AssetEditor key={item.version} catalog={catalog} item={item} label="Änderungen speichern" onSave={async (body) => {
      const signature = JSON.stringify(body);
      if (operation.current?.signature !== signature) operation.current = { signature, key: crypto.randomUUID() };
      const key = operation.current.key;
      try {
        if (temporary) throw new TypeError('Lokaler Gegenstand');
        const updated = await api<Asset>(path, { method: 'PATCH', version: item.version, body, operationId: key });
        setEditing(false);
        operation.current = null;
        await onChange(updated, 'Änderungen gespeichert.');
      } catch (issue) {
        if (!(issue instanceof TypeError)) throw issue;
        const updated = await enqueueAsset(workspaceId, body, key, item);
        setEditing(false);
        operation.current = null;
        await onChange(updated, 'Änderungen lokal gespeichert. Synchronisierung steht aus.');
      }
    }} /> : <dl className="asset-facts">
      {[
        ['Typ', assetTypes[item.type].label], ['Verfügbarkeit', availability[item.status]],
        ['Zustand', item.condition ? conditions[item.condition] : null],
        ['Kategorie', catalog.categories.find((category) => category.id === item.categoryId)?.name],
        ['Eigentümer', catalog.people.find((person) => person.id === item.ownerId)?.displayName],
        ['Verantwortliche Person', catalog.people.find((person) => person.id === item.responsibleId)?.displayName],
        ['Hersteller', item.manufacturer], ['Modell', item.model], ['Seriennummer', item.serialNumber],
        ['Kaufdatum', item.purchaseDate], ['Kaufpreis', item.purchasePrice && `${item.purchasePrice} ${item.currency}`],
        ['Gewicht', item.weight && `${item.weight} kg`], ['Leistungsaufnahme', item.powerW && `${item.powerW} W`],
        ['Tags', item.tags?.join(', ')], ['Beschreibung', item.description], ['Notizen', item.notes],
        ['Letzte Inventur', item.lastInventoryAt && timeLabel(item.lastInventoryAt)],
        ...Object.entries(item.details ?? {}).map(([key, value]) => [assetDetails[key as DetailKey].label, value]),
        ...Object.entries(item.customValues ?? {}).map(([id, value]) => [
          catalog.fields.find((definition) => definition.id === id)?.name, typeof value === 'boolean' ? value ? 'Ja' : 'Nein' : value,
        ]).filter(([label]) => label),
      ].filter(([, value]) => value !== null && value !== undefined && value !== '').map(([label, value]) => <div key={String(label)}>
        <dt>{label}</dt><dd>{value}</dd>
      </div>)}
      {item.productUrl && <div><dt>Produktlink</dt><dd><a target="_blank" rel="noreferrer" href={item.productUrl}>Produkt ansehen</a></dd></div>}
    </dl>}
    {!temporary && !item.deletedAt && !editing && (item.type === 'RACK' || item.type === 'CASE') && <ContainerPanel
      item={item} root={root} editable={editable} reload={async () => onChange(await api<Asset>(path), 'Belegung gespeichert.')} />}
    {!temporary && !item.deletedAt && !editing && <AssetOperations item={item} root={root} locations={locations} editable={editable} onChange={onChange} />}
    {!temporary && !item.deletedAt && !editing && <BarcodeList root={root} asset={item} writable={editable} />}
    {!temporary && !item.deletedAt && !editing && manage && <PublicLink root={root} asset={item} />}
    {!item.deletedAt && <details className="editor-group" open>
      <summary>Dateien ({files.length})</summary>
      {fileNotice && <Notice>{fileNotice}</Notice>}
      <ul className="entry-list">{files.map((file) => <li key={file.id}>
        <div><a href={`/api/v1${path}/files/${file.id}`} download>{file.name}</a><small>{Math.ceil(file.size / 1024)} KB</small></div>
        {editable && <button className="button secondary" onClick={() => {
          if (!window.confirm('Diese Datei aus dem Gegenstand entfernen?')) return;
          void api(`${path}/files/${file.id}`, { method: 'DELETE' }).then(refreshFiles).catch((issue: unknown) => setError(errorMessage(issue)));
        }}>Entfernen</button>}
      </li>)}</ul>
      {editable && <ActionForm compact label="Datei hochladen" onAction={async (form) => {
        const payload = new FormData();
        const file = form.get('file');
        if (!(file instanceof File) || !file.size) return;
        payload.append('file', file);
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
          (byte) => byte.toString(16).padStart(2, '0')).join('');
        const signature = `${fileKind}:${file.name}:${hash}`;
        if (fileOperation.current?.signature !== signature) fileOperation.current = { signature, key: crypto.randomUUID() };
        const operationId = fileOperation.current.key;
        try {
          if (temporary) throw new TypeError('Lokaler Gegenstand');
          await api(`${path}/files?kind=${fileKind}`, { method: 'POST', body: payload, operationId, contentHash: hash });
          await refreshFiles();
          setFileNotice('Datei hochgeladen.');
        } catch (issue) {
          if (!(issue instanceof TypeError)) throw issue;
          await enqueueWorkflow(workspaceId, {
            operationId, entityId: item.id, action: 'asset.file', payload: {},
            attachment: { file, kind: fileKind, hash },
          });
          setFileNotice('Datei lokal gespeichert. Der Upload folgt beim Synchronisieren.');
        }
        fileOperation.current = null;
      }}>
        <label>Art<select name="kind" value={fileKind} onChange={(event) => setFileKind(event.target.value)}><option value="PHOTO">Foto</option><option value="INVOICE">Rechnung (PDF)</option><option value="MANUAL">Anleitung (PDF)</option></select></label>
        <label>Datei<input type="file" name="file"
          accept={fileKind === 'PHOTO' ? 'image/jpeg,image/png,image/webp' : 'application/pdf'} required /></label>
      </ActionForm>}
    </details>}
    {!item.deletedAt && <details className="editor-group"><summary>Verlauf</summary>
      <ul className="entry-list">{history.map((entry) => <li key={entry.id}>
        <strong>{({
          'asset.created': 'Erfasst', 'asset.updated': 'Bearbeitet', 'asset.duplicated': 'Als Kopie erfasst',
          'asset.archive': 'Archiviert', 'asset.trash': 'In den Papierkorb verschoben', 'asset.restore': 'Wiederhergestellt',
          'asset.file_added': 'Datei hinzugefügt', 'asset.file_removed': 'Datei entfernt',
        } as Record<string, string>)[entry.action] ?? 'Geändert'}</strong>
        <time dateTime={entry.createdAt}>{timeLabel(entry.createdAt)}</time>
      </li>)}</ul>
      {history.length === 0 && <p className="muted">Für diesen Gegenstand gibt es noch keine Einträge.</p>}
    </details>}
  </section>;
}

export function InventoryPage({ workspace, preferences, onPreferences, initialItem, initialLocation, onLabel }: {
  workspace: Workspace; preferences: UiPreferences; onPreferences: (preferences: UiPreferences) => void;
  initialItem?: Asset; initialLocation?: string; onLabel: (asset: Asset) => void;
}) {
  const root = `/workspaces/${workspace.id}`;
  const base = `${root}/assets`;
  const writable = workspace.permissions.includes('inventory.write');
  const manage = workspace.permissions.includes('inventory.manage');
  const [catalog, setCatalog] = useState<Catalog>();
  const [results, setResults] = useState<Result>();
  const [locations, setLocations] = useState<Location[]>([]);
  const [view, setView] = useState<View>('active');
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [category, setCategory] = useState('');
  const [locationFilter, setLocationFilter] = useState(initialLocation ?? '');
  const [permissionError, setPermissionError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const [mode, setMode] = useState<'list' | 'new' | 'bulk' | 'catalog' | 'locations' | 'exchange'>('list');
  const [selection, setSelection] = useState<Asset[]>([]);
  const [selected, setSelected] = useState<Asset | undefined>(initialItem);
  const [template, setTemplate] = useState<Template>();
  const [operation, setOperation] = useState(() => crypto.randomUUID());
  const [entityId, setEntityId] = useState(() => crypto.randomUUID());
  const visibleColumns = preferences.columns ?? normalColumns;
  const after = cursors.at(-1);

  const reloadCatalog = async () => setCatalog(await api<Catalog>(`${root}/catalog`));
  const reloadLocations = async () => setLocations(await api<Location[]>(`${root}/locations`));
  function startAsset() {
    setMode('new'); setTemplate(undefined); setSelected(undefined); setOperation(crypto.randomUUID()); setEntityId(crypto.randomUUID());
  }
  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (event.key.toLowerCase() === 'n' && writable && !target?.closest('input, textarea, select, [contenteditable="true"]')) {
        event.preventDefault(); startAsset();
      }
      if (event.key.toLowerCase() === 's') {
        const form = target?.closest('form');
        if (form instanceof HTMLFormElement) { event.preventDefault(); form.requestSubmit(); }
      }
    }
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, [writable]);
  const read = useCallback(async (signal?: AbortSignal) => {
    const params = new URLSearchParams({ view });
    if (query.trim()) params.set('q', query.trim());
    if (type) params.set('type', type);
    if (category) params.set('categoryId', category);
    if (locationFilter) params.set('locationId', locationFilter);
    if (after) params.set('after', after);
    try {
      return await api<Result>(`${base}?${params}`, signal ? { signal } : {});
    } catch (issue) {
      if (!(issue instanceof TypeError) || signal?.aborted) throw issue;
      const term = query.trim().toLocaleLowerCase('de-DE');
      const local = (await workspaceAssets(workspace.id)).filter((item) =>
        (view === 'trash' ? Boolean(item.deletedAt) : !item.deletedAt && Boolean(item.archivedAt) === (view === 'archive'))
        && (!type || item.type === type) && (!category || item.categoryId === category) && (!after || item.id > after)
        && (!locationFilter || item.locationId === locationFilter)
        && (!term || [item.name, item.inventoryNumber, item.manufacturer, item.model, item.serialNumber]
          .some((value) => value?.toLocaleLowerCase('de-DE').includes(term)))).sort((a, b) => a.id.localeCompare(b.id));
      const page = local.slice(0, 50);
      return { items: page, next: local.length > 50 ? page.at(-1)?.id ?? null : null };
    }
  }, [view, query, type, category, locationFilter, after, base, workspace.id]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([cachedRead<Catalog>(workspace.id, `${root}/catalog`, options.signal), cachedRead<Location[]>(workspace.id, `${root}/locations`, options.signal)])
      .then(([catalog, locations]) => { setCatalog(catalog); setLocations(locations); }).catch((issue: unknown) => {
      if (!controller.signal.aborted) setPermissionError(errorMessage(issue));
    });
    return () => controller.abort();
  }, [root, workspace.id]);

  useEffect(() => {
    function updated(event: Event) {
      if (!(event instanceof CustomEvent) || event.detail !== workspace.id || !navigator.onLine) return;
      void read().then(setResults).catch(() => undefined);
      if (selected) void workspaceAssets(workspace.id).then((local) => {
        const latest = local.find((asset) => asset.id === selected.id);
        if (latest) setSelected((current) => current?.id === latest.id ? latest : current);
      }).catch(() => undefined);
    }
    window.addEventListener('stage-sync', updated);
    return () => window.removeEventListener('stage-sync', updated);
  }, [read, workspace.id, selected]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void read(controller.signal).then((result) => { if (!controller.signal.aborted) setResults(result); }).catch((issue: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(issue));
      });
    }, query ? 200 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [read, query]);

  async function onChange(item?: Asset, message?: string) {
    setSelected(item);
    setNotice(message ?? '');
    setMode('list');
    setResults(await read());
  }

  function show(next: View) {
    setSelected(undefined);
    setMode('list');
    setView(next);
    setCursors([]);
    setSelection([]);
    setError('');
  }

  if (permissionError) return <Notice error>{permissionError}</Notice>;
  if (!catalog) return <p role="status">Inventar wird geladen …</p>;

  return <div className="page-stack">
    <header className="page-toolbar">
      <div className="page-heading"><h1>{mode === 'catalog' ? 'Inventar einrichten' : 'Inventar'}</h1>
        <p>{workspace.name} <span aria-hidden="true">·</span> {workspace.kind === 'SHARED' ? 'Gemeinsamer Bereich' : 'Privater Bereich'}</p></div>
      <div className="button-row">
        {mode !== 'list' && <button className="button secondary" onClick={() => setMode('list')}><ChevronLeft size={17} /> Zur Übersicht</button>}
        {mode === 'list' && manage && <button className="button secondary" onClick={() => { setMode('catalog'); setSelected(undefined); }}><Settings2 size={17} /> Katalog</button>}
        {mode === 'list' && <button className="button secondary" onClick={() => { setMode('locations'); setSelected(undefined); }}><MapPin size={17} /> Standorte</button>}
        {mode === 'list' && <button className="button secondary" onClick={() => { setMode('exchange'); setSelected(undefined); }}><FileSpreadsheet size={17} /> Import und Export</button>}
        {mode === 'list' && writable && <button className="button secondary" onClick={() => { setMode('bulk'); setSelected(undefined); }}><ListPlus size={17} /> Massenerfassung</button>}
        {mode === 'list' && writable && <button className="button primary" onClick={startAsset}><Plus size={17} /> Gegenstand erfassen</button>}
      </div>
    </header>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    {mode === 'catalog' && <CatalogPage base={root} catalog={catalog} reload={reloadCatalog} />}
    {mode === 'locations' && <LocationsPage root={root} items={locations} manage={manage} reload={reloadLocations} />}
    {mode === 'exchange' && <ExchangePage root={root} writable={writable} query={query} onChange={async () => setResults(await read())} />}
    {mode === 'list' && selection.length > 0 && <section className="panel">
      <header className="page-toolbar"><h2>{selection.length} für Massenbearbeitung ausgewählt</h2>
        <button className="button secondary" onClick={() => setSelection([])}>Auswahl löschen</button></header>
      <ActionForm compact label="Änderungen für Auswahl speichern" onAction={async (form) => {
        const categoryId = field(form, 'categoryId');
        const condition = field(form, 'condition');
        const status = field(form, 'status');
        const result = await api<{ count: number }>(`${base}/bulk/edit`, { method: 'PATCH', operationId: crypto.randomUUID(), body: {
          items: selection.map(({ id, version }) => ({ id, version })),
          changes: { ...(categoryId && { categoryId: categoryId === 'none' ? null : categoryId }),
            ...(condition && { condition }), ...(status && { status }) },
        } });
        setSelection([]);
        await onChange(undefined, `${result.count} Gegenstände bearbeitet.`);
      }}>
        <div className="field-pair">
          <label>Kategorie<select name="categoryId"><option value="">Unverändert</option>
            <option value="none">Ohne Kategorie</option><CategoryOptions categories={catalog.categories} /></select></label>
          <label>Zustand<select name="condition"><option value="">Unverändert</option>
            {Object.entries(conditions).map(([key, value]) => <option value={key} key={key}>{value}</option>)}</select></label>
          <label>Verfügbarkeit<select name="status"><option value="">Unverändert</option>
            {Object.entries(availability).filter(([key]) => key !== 'ARCHIVED').map(([key, value]) => <option value={key} key={key}>{value}</option>)}</select></label>
        </div>
      </ActionForm>
    </section>}
    {mode === 'bulk' && <BulkEntry base={base} onComplete={(count) => onChange(undefined, `${count} Gegenstände erfasst.`)} />}
    {mode === 'new' && <section className="panel">
      <h2><Plus size={19} /> Gegenstand erfassen</h2>
      {catalog.templates.length > 0 && <label>Vorlage<select value={template?.id ?? ''} onChange={(event) => {
        setTemplate(catalog.templates.find((candidate) => candidate.id === event.target.value));
      }}>
        <option value="">Ohne Vorlage</option>{catalog.templates.map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}
      </select></label>}
      <AssetEditor key={template?.id ?? 'new'} catalog={catalog} {...(template && { draft: template.payload })}
        label="Gegenstand speichern" onSave={async (body) => {
          const input = { ...body, id: entityId };
          try {
            const created = await api<Asset>(base, { method: 'POST', operationId: operation, body: input });
            const printMode = preferences.printAfterSave ?? 'ask';
            await onChange(created, printMode === 'ask'
              ? 'Gegenstand erfasst. Wähle „Etikett erstellen“, um das Etikett zu gestalten oder zu drucken.'
              : 'Gegenstand erfasst.');
            if (printMode === 'auto' && workspace.permissions.includes('print.use')) {
              const printerId = preferences.defaultPrinterId;
              if (!printerId) { setError('Gegenstand erfasst. Für den automatischen Druck fehlt ein Standarddrucker.'); return; }
              try {
                await api(`${root}/print/jobs`, {
                  method: 'POST', operationId: crypto.randomUUID(), body: { printerId, assetIds: [created.id] },
                });
                setNotice('Gegenstand erfasst und Druckauftrag erstellt.');
              } catch (issue) { setError(`Gegenstand erfasst. Druckauftrag fehlgeschlagen. ${errorMessage(issue)}`); }
            }
          } catch (issue) {
            if (!(issue instanceof TypeError)) throw issue;
            const draft = await enqueueAsset(workspace.id, input, operation);
            await onChange(draft, 'Gegenstand lokal erfasst. Die Inventarnummer folgt beim Synchronisieren.');
          }
        }} />
    </section>}
    {mode === 'list' && selected && <AssetDetail key={selected.id} item={selected} catalog={catalog} base={base}
      root={root} locations={locations} workspaceId={workspace.id}
      writable={writable} manage={manage} onChange={onChange} onClose={() => setSelected(undefined)} onLabel={onLabel} />}
    {mode === 'list' && <section className="panel table-panel">
      <div className="inventory-tools">
        <div className="segmented" aria-label="Inventaransicht">
          <button aria-pressed={view === 'active'} onClick={() => show('active')}><Box size={16} /> Bestand</button>
          <button aria-pressed={view === 'archive'} onClick={() => show('archive')}><Archive size={16} /> Archiv</button>
          {manage && <button aria-pressed={view === 'trash'} onClick={() => show('trash')}>Papierkorb</button>}
        </div>
        <div className="inventory-filters">
          <label className="inventory-search"><Search size={17} aria-hidden="true" /><input value={query} aria-label="Inventar durchsuchen"
            placeholder="Inventar durchsuchen" onChange={(event) => { setQuery(event.target.value); setCursors([]); }} /></label>
          <label className="inventory-select"><select aria-label="Typ filtern" value={type} onChange={(event) => { setType(event.target.value); setCursors([]); }}>
            <option value="">Alle Typen</option>
            {Object.entries(assetTypes).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
          </select><ChevronDown size={16} aria-hidden="true" /></label>
          <label className="inventory-select"><select aria-label="Kategorie filtern" value={category} onChange={(event) => { setCategory(event.target.value); setCursors([]); }}>
            <option value="">Alle Kategorien</option><CategoryOptions categories={catalog.categories} />
          </select><ChevronDown size={16} aria-hidden="true" /></label>
          {locations.length > 0 && <label className="inventory-select"><select aria-label="Standort filtern" value={locationFilter}
            onChange={(event) => { setLocationFilter(event.target.value); setCursors([]); }}>
            <option value="">Alle Standorte</option><LocationOptions items={locations} />
          </select><ChevronDown size={16} aria-hidden="true" /></label>}
        </div>
        <details className="editor-group"><summary>Tabellenspalten</summary>
          <ActionForm compact key={visibleColumns.join(',')} label="Spalten speichern" onAction={async (form) => {
            const updated = await api<UiPreferences>('/me/preferences', { method: 'PATCH', body: { columns: form.getAll('column') } });
            onPreferences(updated);
          }}>
            <div className="button-row">{inventoryColumns.map((key) => <label className="checkbox" key={key}>
              <input type="checkbox" name="column" value={key} defaultChecked={visibleColumns.includes(key)} />{columns[key]}
            </label>)}</div>
          </ActionForm>
        </details>
      </div>
      {!results ? <p className="table-state" role="status">Gegenstände werden geladen …</p> : results.items.length === 0
        ? <p className="table-state">Keine Gegenstände in dieser Ansicht.</p>
        : <div className="table-scroll"><table>
          <thead><tr>{writable && view === 'active' && <th className="selection-cell">Auswahl</th>}
            <th>Bezeichnung</th>{visibleColumns.map((key) => <th key={key}>{columns[key]}</th>)}</tr></thead>
          <tbody>{results.items.map((item) => <tr key={item.id}>
            {writable && view === 'active' && <td className="selection-cell"><input type="checkbox" aria-label={`${item.name} auswählen`}
              disabled={item.version === '0'} checked={selection.some(({ id }) => id === item.id)} onChange={(event) => setSelection(
                event.target.checked ? [...selection, item] : selection.filter(({ id }) => id !== item.id),
              )} /></td>}
            <td><button className="item-link" onClick={() => setSelected(item)}><span className="item-icon"><Box size={17} /></span>
              <span><strong>{item.name}</strong>{(item.manufacturer || item.model) && <small>{[item.manufacturer, item.model].filter(Boolean).join(' ')}</small>}</span>
            </button></td>
            {visibleColumns.map((key) => <td key={key}>{({
              inventoryNumber: <code>{item.inventoryNumber}</code>, type: assetTypes[item.type].label,
              category: catalog.categories.find((candidate) => candidate.id === item.categoryId)?.name ?? '–',
              status: <span className="status" data-status={item.status}>{item.deletedAt ? 'Papierkorb' : availability[item.status]}</span>,
              manufacturer: item.manufacturer ?? '–', location: locations.find((loc) => loc.id === item.locationId)?.name ?? '–',
              quantity: [item.quantity, item.unit].filter(Boolean).join(' ') || '–', condition: item.condition ? conditions[item.condition] : '–',
            } satisfies Record<InventoryColumn, React.ReactNode>)[key]}</td>)}
          </tr>)}</tbody>
        </table></div>}
      {results && (results.next || cursors.length > 0) && <div className="pagination">
        <button className="button secondary" disabled={!cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}><ChevronLeft size={17} /> Zurück</button>
        <span>Seite {cursors.length + 1}</span>
        <button className="button secondary" disabled={!results.next} onClick={() => { if (results.next) setCursors([...cursors, results.next]); }}>Weiter <ChevronRight size={17} /></button>
      </div>}
    </section>}
  </div>;
}
