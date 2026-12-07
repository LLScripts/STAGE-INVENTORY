import { useEffect, useRef, useState } from 'react';
import { Camera, Flashlight, Link2, ScanLine, Volume2 } from 'lucide-react';
import type { IScannerControls } from '@zxing/browser';
import type { Asset, Location } from '@stage/shared';
import { api, errorMessage } from './api';
import type { Workspace } from './api';
import { ActionForm, field, Notice } from './forms';
import { cachedRead, enqueueWorkflow, workspaceAssets } from './offline';
import { LocationOptions } from './stock-page';

interface Hit { code: string; items: Asset[]; location: Pick<Location, 'id' | 'code' | 'name'> | null; more: boolean }
interface Choice { id: string; name: string; closedAt?: string | null; status?: string }
interface Page<T> { items: T[] }
const modes = {
  lookup: 'Nachschlagen', inventory: 'Inventur', move: 'Umlagern', loan: 'Ausleihen',
  return: 'Rückgabe', pack: 'Packen', check: 'Prüfen', assign: 'Zuordnen',
};
type Mode = keyof typeof modes;
const symbologies = ['CODE_128', 'QR_CODE', 'DATA_MATRIX', 'EAN_8', 'EAN_13', 'UPC_A', 'UPC_E', 'UNKNOWN'];

export function BarcodeList({ root, asset, writable }: { root: string; asset: Asset; writable: boolean }) {
  const path = `${root}/assets/${asset.id}/barcodes`;
  const [data, setData] = useState<{ inventoryNumber: string; codes: { id: string; value: string; kind: string; symbology: string }[] }>();
  const [error, setError] = useState('');
  async function reload() { setData(await api(path)); }

  return <details className="editor-group" onToggle={(event) => {
    if (event.currentTarget.open && !data) void reload().catch((issue: unknown) => setError(errorMessage(issue)));
  }}>
    <summary><ScanLine size={16} /> Barcodes</summary>
    {error && <Notice error>{error}</Notice>}
    {data && <>
      <p>Inventarnummer <code>{data.inventoryNumber}</code></p>
      <ul className="entry-list">{data.codes.map((code) => <li key={code.id}>
        <div><code>{code.value}</code><small>{code.kind === 'PRODUCT' ? 'Herstellercode' : 'Eigener Code'} · {code.symbology}</small></div>
        {writable && <button className="button secondary" onClick={() => {
          if (!window.confirm('Code von diesem Gegenstand entfernen?')) return;
          void api(`${path}/${code.id}`, { method: 'DELETE' }).then(reload).catch((issue: unknown) => setError(errorMessage(issue)));
        }}>Entfernen</button>}
      </li>)}</ul>
    </>}
    {writable && <CodeAssignment path={path} onSaved={reload} />}
  </details>;
}

function CodeAssignment({ path, value, onSaved }: { path: string; value?: string; onSaved: () => Promise<void> }) {
  return <ActionForm compact label="Code zuordnen" onAction={async (form) => {
    await api(path, { method: 'POST', body: { value: field(form, 'value'), kind: field(form, 'kind'), symbology: field(form, 'symbology') } });
    await onSaved();
  }}>
    <label>Code<input name="value" defaultValue={value} required maxLength={200} /></label>
    <div className="field-pair">
      <label>Art<select name="kind"><option value="PRODUCT">Herstellercode</option><option value="CUSTOM">Eigener Code</option></select></label>
      <label>Format<select name="symbology" defaultValue="UNKNOWN">{symbologies.map((symbol) =>
        <option key={symbol} value={symbol}>{symbol === 'UNKNOWN' ? 'Unbekannt' : symbol.replaceAll('_', ' ')}</option>)}</select></label>
    </div>
  </ActionForm>;
}

function CameraControl({ active, receive, onError, stopped }: {
  active: boolean; receive: (value: string) => void; onError: (message: string) => void; stopped: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const controls = useRef<IScannerControls>(null);
  const callbacks = useRef({ receive, onError, stopped });
  const [torch, setTorch] = useState(false);
  const [torchAvailable, setTorchAvailable] = useState(false);
  useEffect(() => { callbacks.current = { receive, onError, stopped }; }, [receive, onError, stopped]);
  useEffect(() => {
    const element = video.current;
    if (!active || !element) return;
    let cancelled = false;
    setTorch(false);
    setTorchAvailable(false);
    void Promise.all([import('@zxing/browser'), import('@zxing/library')]).then(async ([browser, zxing]) => {
      if (cancelled) return;
      const hints = new Map([[zxing.DecodeHintType.POSSIBLE_FORMATS, [
        zxing.BarcodeFormat.CODE_128, zxing.BarcodeFormat.QR_CODE, zxing.BarcodeFormat.DATA_MATRIX, zxing.BarcodeFormat.EAN_13,
        zxing.BarcodeFormat.EAN_8, zxing.BarcodeFormat.UPC_A, zxing.BarcodeFormat.UPC_E,
      ]]]);
      const reader = new browser.BrowserMultiFormatReader(hints, { delayBetweenScanSuccess: 600 });
      const scanner = await reader.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } }, audio: false }, element, (result) => {
        if (result && !cancelled) callbacks.current.receive(result.getText());
      });
      if (cancelled) scanner.stop();
      else {
        controls.current = scanner;
        setTorchAvailable(Boolean(scanner.switchTorch));
      }
    }).catch(() => {
      if (cancelled) return;
      callbacks.current.onError('Die Kamera ist nicht verfügbar. Verwende die manuelle Eingabe oder einen Tastaturscanner.');
      callbacks.current.stopped();
    });
    return () => {
      cancelled = true;
      controls.current?.stop();
      controls.current = null;
      if (element.srcObject instanceof MediaStream) element.srcObject.getTracks().forEach((track) => track.stop());
      element.srcObject = null;
    };
  }, [active]);
  if (!active) return null;
  return <div className="scanner-camera">
    <video ref={video} muted playsInline aria-label="Kameravorschau" />
    {torchAvailable && <button className="button secondary" aria-pressed={torch} onClick={() => {
      void controls.current?.switchTorch?.(!torch).then(() => setTorch(!torch)).catch(() => onError('Das Kameralicht ist nicht verfügbar.'));
    }}><Flashlight size={16} /> Licht</button>}
  </div>;
}

export function ScannerPage({ workspace, onAsset, onLoan }: {
  workspace: Workspace; onAsset: (asset: Asset) => void; onLoan: (asset: Asset) => void;
}) {
  const root = `/workspaces/${workspace.id}`;
  const writable = workspace.permissions.includes('inventory.write');
  const [mode, setMode] = useState<Mode>('lookup');
  const [camera, setCamera] = useState(false);
  const [nativeScanning, setNativeScanning] = useState(false);
  const device = window.Capacitor?.Plugins.StageDevice;
  const [continuous, setContinuous] = useState(false);
  const [sound, setSound] = useState(true);
  const [vibration, setVibration] = useState(true);
  const [formCode, setFormCode] = useState('');
  const [hit, setHit] = useState<Hit>();
  const [selected, setSelected] = useState<Asset>();
  const [options, setOptions] = useState<Choice[]>([]);
  const [places, setPlaces] = useState<Location[]>([]);
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [checkRows, setCheckRows] = useState<{ code: string; quantity: string }[]>([]);
  const [missingRows, setMissingRows] = useState<{ code: string; name: string; expected: string; actual: string }[]>([]);
  const formInput = useRef<HTMLInputElement>(null);
  const last = useRef<{ key: string; at: number }>(null);
  const inflight = useRef(false);
  const soundContext = useRef<AudioContext>(null);
  const modeRef = useRef<Mode>(mode);

  useEffect(() => () => { void soundContext.current?.close(); }, []);
  useEffect(() => {
    setOptions([]);
    setTarget('');
    const controller = new AbortController();
    const source = mode === 'inventory' ? 'inventories' : mode === 'pack' ? 'events' : mode === 'return' ? 'loans' : null;
    if (source) {
      void cachedRead<Page<Choice>>(workspace.id, `${root}/${source}`, controller.signal).then((result) => {
        if (!controller.signal.aborted) setOptions(result.items.filter((item) => !item.closedAt && (!item.status || item.status === 'ACTIVE')));
      }).catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    } else if (mode === 'move') {
      void cachedRead<Location[]>(workspace.id, `${root}/locations`, controller.signal).then(setPlaces)
        .catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    } else if (mode === 'check') {
      void cachedRead<Page<Asset>>(workspace.id, `${root}/assets?type=CASE&limit=100`, controller.signal).then((result) => setOptions(result.items))
        .catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    }
    return () => controller.abort();
  }, [mode, root, workspace.id]);

  function unlockAudio() {
    if (!sound || !window.AudioContext) return;
    soundContext.current ??= new AudioContext();
    void soundContext.current.resume().catch(() => undefined);
  }

  function feedback() {
    const context = soundContext.current;
    if (sound && context?.state === 'running') {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 900;
      gain.gain.value = .12;
      oscillator.connect(gain).connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + .075);
    }
    if (vibration && navigator.vibrate) navigator.vibrate(45);
  }

  async function resolve(input: string, nativeFeedback = false) {
    const code = input.trim();
    if (!code || inflight.current) return;
    const tag = `${mode}|${target}|${code}`;
    const now = performance.now();
    if (last.current?.key === tag && now - last.current.at < 950) return;
    last.current = { key: tag, at: now };
    inflight.current = true;
    setError('');
    setNotice('');
    try {
      const result = await api<Hit>(`${root}/scan/resolve`, { method: 'POST', body: { code } }).catch(async (issue: unknown): Promise<Hit> => {
        if (!(issue instanceof TypeError)) throw issue;
        const [assets, locations] = await Promise.all([
          workspaceAssets(workspace.id),
          cachedRead<Location[]>(workspace.id, `${root}/locations`).catch(() => []),
        ]);
        const items = assets.filter((asset) => !asset.archivedAt && !asset.deletedAt
          && (asset.inventoryNumber.toUpperCase() === code.toUpperCase() || asset.scanCodes?.includes(code)));
        return { code, items: items.slice(0, 100), location: locations.find((location) => location.code === code.toUpperCase()) ?? null,
          more: items.length > 100 };
      });
      if (modeRef.current !== mode) return;
      setHit(result);
      setSelected(result.items.length === 1 ? result.items[0] : undefined);
      setFormCode('');
      if (!nativeFeedback && (result.items.length || result.location)) feedback();
      if (!continuous) setCamera(false);
      if (continuous) requestAnimationFrame(() => formInput.current?.focus());
    } catch (issue) {
      setError(errorMessage(issue));
    } finally {
      inflight.current = false;
    }
  }

  async function toggleCamera() {
    unlockAudio();
    setError('');
    if (!device) { setCamera(!camera); return; }
    if (nativeScanning) return;
    setNativeScanning(true);
    try {
      const listener = await device.addListener('barcode', ({ value }) => void resolve(value, true));
      try { await device.scan({ continuous, sound, vibration }); }
      finally { await listener.remove(); }
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Die Kamera ist nicht verfügbar.');
    } finally { setNativeScanning(false); }
  }

  const [assignment, setAssignment] = useState<Asset[]>([]);
  const operation = useRef<{ signature: string; key: string }>(null);

  async function perform(form: FormData) {
    if (!selected || !target) return;
    const amount = field(form, 'quantity').replace(',', '.') || '1';
    if (mode === 'check') {
      const scans = [...checkRows, { code: selected.inventoryNumber, quantity: amount }];
      const result = await api<{ complete: boolean; rows: typeof missingRows }>(`${root}/containers/${target}/check`, { method: 'POST', body: { scans } });
      setCheckRows(scans);
      setMissingRows(result.rows.filter((row) => row.expected !== row.actual));
      setNotice(result.complete ? 'Case vollständig.' : 'Scan übernommen. Der Case-Inhalt weicht vom Soll ab.');
      return;
    }
    const actions = {
      inventory: { path: `${root}/inventories/${target}/scan`, body: { code: selected.inventoryNumber, quantity: amount } },
      move: { path: `${root}/assets/${selected.id}/move`, body: { locationId: target === 'unassigned' ? null : target } },
      return: { path: `${root}/loans/${target}/returns`, body: { assetId: selected.id, quantity: amount } },
      pack: { path: `${root}/packing-lists/${target}/scan`, body: { code: selected.inventoryNumber, quantity: amount, action: field(form, 'direction') } },
    };
    if (mode !== 'inventory' && mode !== 'move' && mode !== 'return' && mode !== 'pack') return;
    const action = actions[mode];
    const signature = JSON.stringify(action);
    if (operation.current?.signature !== signature) operation.current = { signature, key: crypto.randomUUID() };
    const operationId = operation.current.key;
    let result: { result?: string };
    try {
      result = await api<{ result?: string }>(action.path, {
        method: 'POST', operationId, body: action.body, ...(mode === 'move' && { version: selected.version }),
      });
    } catch (issue) {
      if (!(issue instanceof TypeError) || mode === 'return') throw issue;
      await enqueueWorkflow(workspace.id, { operationId, entityId: mode === 'move' ? selected.id : target,
        action: mode === 'move' ? 'asset.move' : mode === 'pack' ? 'packing.scan' : 'inventory.scan',
        payload: action.body, ...(mode === 'move' && { baseVersion: selected.version }) });
      setNotice('Aktion lokal gespeichert. Sie wird beim Synchronisieren geprüft.');
      operation.current = null;
      return;
    }
    operation.current = null;
    setNotice(result.result === 'DUPLICATE' ? 'Doppelter Scan.' : result.result === 'OUTSIDE_SCOPE' ? 'Der Gegenstand gehört nicht zum Inventurbereich.' : 'Aktion gespeichert.');
    if (mode === 'move') setSelected(undefined);
  }

  const needsTarget = ['inventory', 'move', 'return', 'pack', 'check'].includes(mode);
  return <div className="page-stack">
    <header className="page-heading"><h1>Scanner</h1><p>{workspace.name}</p></header>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    <section className="panel">
      <div className="page-toolbar"><h2><ScanLine size={20} /> Code erfassen</h2>
        <button className={camera ? 'button secondary' : 'button primary'} disabled={nativeScanning} onClick={() => void toggleCamera()}>
          <Camera size={18} /> {camera ? 'Kamera schließen' : 'Kamera starten'}
        </button>
      </div>
      <label>Scanmodus<select value={mode} onChange={(event) => {
        const value = event.target.value as Mode; modeRef.current = value; setMode(value); setError('');
        setHit(undefined); setSelected(undefined); setCheckRows([]); setMissingRows([]);
      }}>{Object.entries(modes).filter(([key]) => writable || key === 'lookup' || key === 'check').map(([key, name]) =>
        <option key={key} value={key}>{name}</option>)}</select></label>
      {needsTarget && <label>{mode === 'move' ? 'Zielstandort' : 'Vorgang'}<select value={target} onChange={(event) => {
        setTarget(event.target.value); setCheckRows([]); setMissingRows([]);
      }}>
        <option value="">Auswählen</option>
        {mode === 'move' ? <><option value="unassigned">Ohne Standort</option><LocationOptions items={places} /></>
          : options.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
      <CameraControl active={camera} receive={(value) => void resolve(value)} onError={setError} stopped={() => setCamera(false)} />
      <ActionForm compact label="Code prüfen" onAction={async (form) => { unlockAudio(); await resolve(field(form, 'code')); }}>
        <label>Barcode, QR-Code oder Inventarnummer<input ref={formInput} name="code" value={formCode} onChange={(event) => setFormCode(event.target.value)}
          autoComplete="off" autoFocus maxLength={200} required /></label>
      </ActionForm>
      <div className="button-row">
        <label className="checkbox"><input type="checkbox" checked={continuous} onChange={(event) => setContinuous(event.target.checked)} /> Dauerscan</label>
        <label className="checkbox"><input type="checkbox" checked={sound} onChange={(event) => setSound(event.target.checked)} /><Volume2 size={16} /> Signalton</label>
        <label className="checkbox"><input type="checkbox" checked={vibration} onChange={(event) => setVibration(event.target.checked)} /> Vibration</label>
      </div>
    </section>
    {hit && <section className="panel">
      <h2>Treffer für <code>{hit.code}</code></h2>
      {hit.location && <p>Lagerplatz {hit.location.name} · <code>{hit.location.code}</code></p>}
      {hit.items.length > 0 && <ul className="entry-list">{hit.items.map((item) => <li key={item.id}>
        <div><strong>{item.name}</strong><small>{item.inventoryNumber}</small></div><div className="button-row">
          {mode !== 'lookup' && <button className="button secondary" aria-pressed={selected?.id === item.id} onClick={() => setSelected(item)}>Auswählen</button>}
          <button className="button secondary" onClick={() => onAsset(item)}>Gegenstand öffnen</button>
        </div>
      </li>)}</ul>}
      {!hit.items.length && !hit.location && <>
        <Notice>Unbekannter Code.</Notice>
        {/^[0-9]{8,14}$/.test(hit.code) && <a className="text-button" rel="noreferrer" target="_blank"
          href={`https://www.google.com/search?q=${encodeURIComponent(hit.code)}`}>Produkt extern suchen</a>}
        {writable && <ActionForm compact label="Gegenstand zur Zuordnung suchen" onAction={async (form) => {
          setAssignment((await api<Page<Asset>>(`${root}/assets?q=${encodeURIComponent(field(form, 'q'))}&limit=20`)).items);
        }}><label>Name oder Inventarnummer<input name="q" maxLength={100} required /></label></ActionForm>}
        {writable && assignment.length > 0 && <ul className="entry-list">{assignment.map((item) => <li key={item.id}>
          <div>{item.name}<small>{item.inventoryNumber}</small></div>
          <button className="button secondary" onClick={() => { setSelected(item); modeRef.current = 'assign'; setMode('assign'); }}>
            <Link2 size={16} /> Zuordnen
          </button>
        </li>)}</ul>}
      </>}
      {hit.more && <p className="muted">Es gibt weitere Treffer. Suche gezielt nach der Inventarnummer.</p>}
      {selected && mode === 'assign' && writable && <CodeAssignment key={`${selected.id}:${hit.code}`}
        path={`${root}/assets/${selected.id}/barcodes`} value={hit.code} onSaved={async () => {
          setNotice('Code zugeordnet.'); setAssignment([]);
          setHit(await api<Hit>(`${root}/scan/resolve`, { method: 'POST', body: { code: hit.code } }));
        }} />}
      {selected && mode === 'loan' && writable && <button className="button primary" onClick={() => onLoan(selected)}>Ausleihe vorbereiten</button>}
      {selected && target && needsTarget && <ActionForm compact label={mode === 'check' ? 'Zum Soll-Ist-Abgleich hinzufügen' : 'Scan buchen'} onAction={perform}>
        {mode !== 'move' && <label>Menge<input name="quantity" inputMode="decimal" defaultValue="1" required maxLength={19} /></label>}
        {mode === 'pack' && <label>Aktion<select name="direction"><option value="PACK">Packen</option><option value="RETURN">Rückpacken</option></select></label>}
      </ActionForm>}
      {missingRows.length > 0 && <ul className="entry-list">{missingRows.map((row) => <li key={row.code}>
        <span>{row.name ?? row.code}</span><small>Soll {row.expected} · Ist {row.actual}</small>
      </li>)}</ul>}
    </section>}
  </div>;
}
