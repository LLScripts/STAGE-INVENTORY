import { useEffect, useRef, useState } from 'react';
import { Cloud, CloudOff, RefreshCw } from 'lucide-react';
import type { Asset } from '@stage/shared';
import { api, errorMessage, timeLabel } from './api';
import { Notice } from './forms';
import { getSyncState, outbox, resolveOutbox, serverAsset, syncWorkspace } from './offline';
import type { OutboxOperation } from './offline';

export function SyncPanel({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const [online, setOnline] = useState(navigator.onLine);
  const [visible, setVisible] = useState(false);
  const [running, setRunning] = useState(false);
  const [pending, setPending] = useState<OutboxOperation[]>([]);
  const [details, setDetails] = useState<{ item: OutboxOperation; server: Asset | undefined }>();
  const [last, setLast] = useState<string>();
  const [error, setError] = useState('');
  const trigger = useRef<() => void>(() => undefined);

  useEffect(() => {
    let stopped = false;
    let active = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 20000;
    async function read() {
      const [operations, state] = await Promise.all([outbox(userId, workspaceId), getSyncState(userId, workspaceId)]);
      if (!stopped) { setPending(operations); setLast(state?.last); }
    }
    function refresh() { void read().catch((issue: unknown) => { if (!stopped) setError(errorMessage(issue)); }); }
    async function run() {
      if (stopped || active) return;
      clearTimeout(timer);
      setOnline(navigator.onLine);
      if (!navigator.onLine) { refresh(); return; }
      active = true;
      setRunning(true);
      try {
        await syncWorkspace(userId, workspaceId);
        if (!stopped) setError('');
        const next = await outbox(userId, workspaceId);
        delay = next.some((item) => item.state === 'pending') ? 3000 : 20000;
      } catch (issue) {
        if (!stopped) setError(errorMessage(issue));
        delay = Math.min(120000, Math.max(delay, 5000) * 2);
      } finally {
        active = false;
        if (!stopped) {
          setRunning(false);
          refresh();
          timer = setTimeout(() => void run(), delay + Math.random() * 1000);
        }
      }
    }
    const online = () => { setOnline(true); void run(); };
    const offline = () => { setOnline(false); refresh(); };
    const changed = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === workspaceId) refresh();
    };
    trigger.current = () => void run();
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    window.addEventListener('stage-sync', changed);
    void run();
    refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      window.removeEventListener('stage-sync', changed);
    };
  }, [userId, workspaceId]);
  useEffect(() => {
    let socket: WebSocket | undefined;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    function connect() {
      if (stopped || !navigator.onLine || socket) return;
      const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const connection = new WebSocket(`${scheme}//${location.host}/api/v1/workspaces/${workspaceId}/live`);
      socket = connection;
      connection.addEventListener('open', () => { delay = 1000; });
      connection.addEventListener('message', (event) => {
        if (stopped || event.data !== '{"type":"refresh"}') return;
        trigger.current();
        window.dispatchEvent(new Event('stage-notification'));
      });
      connection.addEventListener('close', () => {
        if (socket === connection) socket = undefined;
        if (stopped || !navigator.onLine) return;
        retry = setTimeout(() => {
          void api('/me').then(connect).catch(() => { if (!stopped) connect(); });
        }, delay + Math.random() * 500);
        delay = Math.min(30000, delay * 2);
      });
    }
    const disconnected = () => { clearTimeout(retry); socket?.close(); };
    window.addEventListener('online', connect);
    window.addEventListener('offline', disconnected);
    connect();
    return () => {
      stopped = true;
      disconnected();
      window.removeEventListener('online', connect);
      window.removeEventListener('offline', disconnected);
    };
  }, [workspaceId]);

  function resolve(item: OutboxOperation, keep: boolean) {
    if (!window.confirm(keep ? 'Lokale Felder auf den aktuellen Serverstand anwenden?' : 'Lokalen Vorgang und abhängige Änderungen verwerfen?')) return;
    void resolveOutbox(userId, workspaceId, item, keep).then(() => { setDetails(undefined); trigger.current(); })
      .catch((issue: unknown) => setError(errorMessage(issue)));
  }

  return <div className="notifications">
    <button className="icon-button" aria-expanded={visible} aria-label={
      !online ? 'Offline – Synchronisierung' : pending.length ? `Synchronisierung (${pending.length} offen)` : 'Synchronisierung'
    } onClick={() => setVisible(!visible)}>
      {online ? <Cloud size={18} /> : <CloudOff size={18} />}
      {pending.length > 0 && <span className="notification-badge">{pending.length}</span>}
    </button>
    {visible && <section className="panel notification-panel" aria-label="Synchronisierung">
      <h2>{online ? 'Synchronisierung' : 'Offline'}</h2>
      <p className="muted">{last ? `Letzter Abruf ${timeLabel(last)}` : 'Für diesen Bereich liegt noch kein lokaler Datenstand vor.'}</p>
      {error && <Notice error>{error}</Notice>}
      <button className="button secondary" onClick={() => trigger.current()} disabled={!online || running}>
        <RefreshCw size={17} /> {running ? 'Synchronisiert …' : 'Jetzt synchronisieren'}
      </button>
      {pending.length === 0 && <p className="muted">Keine ausstehenden Änderungen.</p>}
      <ul className="entry-list">{pending.map((operation) => <li key={operation.operationId}>
        <div>
          <strong>{operation.optimistic?.name ?? ({
            'asset.move': 'Umlagerung', 'asset.stock': 'Bestandsbuchung', 'inventory.scan': 'Inventur-Scan', 'packing.scan': 'Packlisten-Scan',
            'repair.open': 'Defektmeldung', 'asset.create': 'Erfassung', 'asset.update': 'Bearbeitung', 'asset.file': 'Datei',
          })[operation.action]}</strong>
          <small>{({ pending: 'Ausstehend', conflict: 'Konflikt', rejected: 'Abgelehnt' })[operation.state]}{operation.message ? ` · ${operation.message}` : ''}</small>
        </div>
        <div className="button-row">
          {operation.state === 'conflict' && operation.action === 'asset.update' && <button className="button secondary" onClick={() => {
            void serverAsset(userId, workspaceId, operation.entityId).then((server) => setDetails({ item: operation, server }))
              .catch((issue: unknown) => setError(errorMessage(issue)));
          }}>Vergleichen</button>}
          <button className="text-button" onClick={() => resolve(operation, false)}>Verwerfen</button>
        </div>
      </li>)}</ul>
      {details && <div className="secret-box">
        <strong>Änderungen überprüfen</strong>
        <pre className="sync-diff">{JSON.stringify(Object.fromEntries(Object.keys(details.item.payload).map((field) => [field, {
          Lokal: details.item.payload[field], Server: details.server?.[field as keyof Asset],
        }])), null, 2)}</pre>
        {details.server && <button className="button primary" onClick={() => resolve(details.item, true)}>Lokale Änderungen übernehmen</button>}
        <button className="text-button" onClick={() => setDetails(undefined)}>Vergleich schließen</button>
      </div>}
      <button className="text-button" onClick={() => setVisible(false)}>Schließen</button>
    </section>}
  </div>;
}
