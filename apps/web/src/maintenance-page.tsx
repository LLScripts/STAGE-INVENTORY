import { useEffect, useRef, useState } from 'react';
import { Search, Wrench } from 'lucide-react';
import { conditions } from '@stage/shared';
import type { Asset } from '@stage/shared';
import { api, errorMessage, timeLabel } from './api';
import type { Workspace } from './api';
import { ActionForm, field, Notice } from './forms';
import { cachedRead, enqueueWorkflow, workspaceAssets } from './offline';

interface Summary { name: string; inventoryNumber: string }
interface Task {
  id: string; title: string; assetId: string; nextDue: string | null; lastCompletedAt: string | null; intervalDays: number | null;
  note: string | null; version: string; asset?: Summary;
}
interface RecordEntry {
  id: string; completedAt: string; successful: boolean; note: string | null; cost: string | null; currency: string | null;
}
interface Repair {
  id: string; description: string; resolution: string | null; assetId: string; resolvedAt: string | null;
  cost: string | null; currency: string | null; version: string; asset?: Summary;
}
interface List<T> { items: T[]; next: string | null }

function DateLabel({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value + 'T12:00:00').toLocaleDateString('de-DE', { dateStyle: 'medium' })}</time>;
}

function MaintenanceFields({ task }: { task?: Task }) {
  return <>
    <label>Wartungstitel<input name="title" defaultValue={task?.title} maxLength={100} required /></label>
    <div className="field-pair">
      <label>Nächster Termin<input name="due" type="date" defaultValue={task?.nextDue ?? ''} required /></label>
      <label>Intervall in Tagen<input name="interval" type="number" min={1} max={36500}
        defaultValue={task?.intervalDays ?? ''} placeholder="Einmalig" /></label>
    </div>
    <label>Notiz<textarea name="note" maxLength={1000} rows={2} defaultValue={task?.note ?? ''} /></label>
  </>;
}

const taskBody = (form: FormData) => ({
  title: field(form, 'title'), nextDue: field(form, 'due'),
  intervalDays: field(form, 'interval') ? Number(field(form, 'interval')) : null, note: field(form, 'note'),
});
const costBody = (form: FormData) => field(form, 'cost')
  ? { cost: field(form, 'cost').replace(',', '.'), currency: field(form, 'currency').toUpperCase() || 'EUR' } : {};

function CostFields() {
  return <div className="field-pair">
    <label>Kosten<input name="cost" inputMode="decimal" maxLength={15} /></label>
    <label>Währung<input name="currency" defaultValue="EUR" maxLength={3} /></label>
  </div>;
}

function OperationCard({ root, task, writable, manage, reload }: {
  root: string; task: Task; writable: boolean; manage: boolean; reload: () => Promise<void>;
}) {
  const path = `${root}/maintenance/${task.id}`;
  const [records, setRecords] = useState<RecordEntry[]>();
  const [edit, setEdit] = useState(false);
  const [error, setError] = useState('');
  const key = useRef(crypto.randomUUID());

  async function history() {
    setRecords((await api<{ records: RecordEntry[] }>(path)).records);
  }

  return <section className="panel">
    <h2>{task.title}</h2><p>{task.asset?.name} <code>{task.asset?.inventoryNumber}</code></p>
    <p>{task.nextDue ? <>Fällig am <DateLabel value={task.nextDue} /></> : 'Abgeschlossen'}{task.intervalDays && ` · Alle ${task.intervalDays} Tage`}</p>
    {task.note && <p className="muted">{task.note}</p>}
    {error && <Notice error>{error}</Notice>}
    <div className="button-row">
      <button className="button secondary" onClick={() => void history().catch((issue: unknown) => setError(errorMessage(issue)))}>Wartungshistorie laden</button>
      {writable && <button className="button secondary" onClick={() => setEdit(!edit)}>{edit ? 'Abbrechen' : 'Wartungsplan bearbeiten'}</button>}
      {manage && <button className="button secondary" onClick={() => {
        if (!window.confirm('Diesen Wartungsplan archivieren?')) return;
        void api(path, { method: 'DELETE', version: task.version }).then(reload).catch((issue: unknown) => setError(errorMessage(issue)));
      }}>Archivieren</button>}
    </div>
    {edit && <ActionForm compact key={task.version} label="Wartungsplan speichern" onAction={async (form) => {
      await api(path, { method: 'PATCH', version: task.version, body: taskBody(form) });
      setEdit(false);
      await reload();
    }}><MaintenanceFields task={task} /></ActionForm>}
    {task.nextDue && writable && <details className="editor-group"><summary>Ergebnis erfassen</summary>
      <ActionForm compact key={task.version} label="Wartungsergebnis speichern" onAction={async (form) => {
        const day = field(form, 'day');
        const timestamp = new Date(`${day}T00:00:00.000Z`).toISOString();
        await api(`${path}/records`, { method: 'POST', version: task.version, operationId: key.current, body: {
          completedAt: timestamp, successful: field(form, 'outcome') === 'success', note: field(form, 'note'), ...costBody(form),
        } });
        key.current = crypto.randomUUID();
        await reload();
        await history();
      }}>
        <div className="field-pair">
          <label>Ausgeführt am<input name="day" type="date" defaultValue={new Date().toISOString().slice(0, 10)} required /></label>
          <label>Ergebnis<select name="outcome"><option value="success">Durchgeführt</option><option value="failure">Fehlgeschlagen</option></select></label>
        </div>
        <label>Notiz<textarea name="note" maxLength={1000} rows={2} /></label>
        <CostFields />
      </ActionForm>
    </details>}
    {records && <ul className="entry-list">{records.map((record) => <li key={record.id}>
      <div><strong>{record.successful ? 'Durchgeführt' : 'Fehlgeschlagen'}</strong>
        <small>{timeLabel(record.completedAt)}{record.cost ? ` · ${record.cost} ${record.currency}` : ''}</small>
        {record.note && <small>{record.note}</small>}</div>
    </li>)}{records.length === 0 && <li>Noch keine Ergebnisse.</li>}</ul>}
  </section>;
}

function RepairCard({ root, repair, writable, reload }: {
  root: string; repair: Repair; writable: boolean; reload: () => Promise<void>;
}) {
  const [edit, setEdit] = useState(false);
  const path = `${root}/repairs/${repair.id}`;
  return <section className="panel">
    <h2>{repair.asset?.name ?? 'Defekt'} <code>{repair.asset?.inventoryNumber}</code></h2>
    <p>{repair.description}</p>
    <p>{repair.resolvedAt ? `Abgeschlossen am ${timeLabel(repair.resolvedAt)}` : 'Offen'}</p>
    {repair.resolution && <p>{repair.resolution}</p>}
    {repair.cost && <p>Kosten {repair.cost} {repair.currency}</p>}
    {!repair.resolvedAt && writable && <>
      <button className="text-button" onClick={() => setEdit(!edit)}>{edit ? 'Abbrechen' : 'Beschreibung bearbeiten'}</button>
      {edit && <ActionForm compact label="Beschreibung speichern" onAction={async (form) => {
        await api(path, { method: 'PATCH', version: repair.version, body: { description: field(form, 'description') } });
        setEdit(false);
        await reload();
      }}><label>Defektbeschreibung<textarea name="description" rows={3} defaultValue={repair.description} maxLength={1000} required /></label></ActionForm>}
      <details className="editor-group"><summary>Reparatur abschließen</summary>
        <ActionForm compact label="Reparatur abschließen" onAction={async (form) => {
          await api(`${path}/resolve`, { method: 'POST', version: repair.version, body: {
            resolution: field(form, 'resolution'), ...(field(form, 'condition') && { condition: field(form, 'condition') }),
            available: form.has('available'), ...costBody(form),
          } });
          await reload();
        }}>
          <label>Ergebnis<textarea name="resolution" maxLength={1000} rows={3} required /></label>
          <label>Zustand nach Reparatur<select name="condition">
            <option value="">Unverändert</option>
            {Object.entries(conditions).map(([key, value]) => <option value={key} key={key}>{value}</option>)}
          </select></label>
          <label className="checkbox"><input type="checkbox" name="available" /> Gegenstand wieder freigeben</label>
          <CostFields />
        </ActionForm>
      </details>
    </>}
  </section>;
}

export function MaintenancePage({ workspace }: { workspace: Workspace }) {
  const root = `/workspaces/${workspace.id}`;
  const writable = workspace.permissions.includes('inventory.write');
  const manage = workspace.permissions.includes('inventory.manage');
  const [mode, setMode] = useState<'maintenance' | 'repairs'>('maintenance');
  const [tasks, setTasks] = useState<List<Task>>();
  const [repairs, setRepairs] = useState<List<Repair>>();
  const [results, setResults] = useState<Asset[]>([]);
  const [selected, setSelected] = useState<Asset>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const key = useRef(crypto.randomUUID());
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([cachedRead<List<Task>>(workspace.id, `${root}/maintenance`, options.signal),
      cachedRead<List<Repair>>(workspace.id, `${root}/repairs`, options.signal)])
      .then(([tasks, repairs]) => { if (!controller.signal.aborted) { setTasks(tasks); setRepairs(repairs); } })
      .catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [root, workspace.id]);

  async function reload() {
    if (mode === 'maintenance') setTasks(await api<List<Task>>(`${root}/maintenance`));
    else setRepairs(await api<List<Repair>>(`${root}/repairs`));
  }

  return <div className="page-stack">
    <header className="page-heading"><h1>Wartung und Defekte</h1><p>{workspace.name}</p></header>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    <div className="segmented" aria-label="Wartungsansicht">
      <button aria-pressed={mode === 'maintenance'} onClick={() => { setMode('maintenance'); setSelected(undefined); }}>Wartungspläne</button>
      <button aria-pressed={mode === 'repairs'} onClick={() => { setMode('repairs'); setSelected(undefined); }}>Defekte und Reparaturen</button>
    </div>
    {writable && <section className="panel">
      <h2><Wrench size={19} /> {mode === 'maintenance' ? 'Wartung planen' : 'Defekt melden'}</h2>
      <ActionForm compact label="Gegenstand suchen" onAction={async (form) => {
        const search = field(form, 'search');
        try {
          const data = await api<List<Asset>>(`${root}/assets?limit=30&q=${encodeURIComponent(search)}`);
          setResults(data.items);
        } catch (issue) {
          if (!(issue instanceof TypeError)) throw issue;
          setResults((await workspaceAssets(workspace.id)).filter((item) => (item.name + item.inventoryNumber)
            .toLocaleLowerCase('de-DE').includes(search.toLocaleLowerCase('de-DE')) && !item.archivedAt && !item.deletedAt).slice(0, 30));
        }
      }}><label><span><Search size={15} /> Name oder Inventarnummer</span><input name="search" maxLength={100} required /></label></ActionForm>
      <ul className="entry-list">{results.map((asset) => <li key={asset.id}>
        <span>{asset.name} <code>{asset.inventoryNumber}</code></span>
        <button className="button secondary" onClick={() => { setSelected(asset); key.current = crypto.randomUUID(); }}>Auswählen</button>
      </li>)}</ul>
      {selected && <ActionForm key={selected.id} compact label={mode === 'maintenance' ? 'Wartungsplan speichern' : 'Defekt erfassen'} onAction={async (form) => {
        const payload = { assetId: selected.id, ...(mode === 'maintenance' ? taskBody(form) : { description: field(form, 'description') }) };
        try {
          await api(`${root}/${mode}`, { method: 'POST', operationId: key.current, body: payload });
          await reload();
        } catch (issue) {
          if (!(issue instanceof TypeError) || mode !== 'repairs') throw issue;
          await enqueueWorkflow(workspace.id, { action: 'repair.open', entityId: selected.id, operationId: key.current, payload });
          setNotice('Defekt lokal erfasst. Die Meldung wird synchronisiert, sobald der Server erreichbar ist.');
        }
        setSelected(undefined);
      }}>
        <strong>{selected.name} · {selected.inventoryNumber}</strong>
        {mode === 'maintenance' ? <MaintenanceFields /> : <label>Defektbeschreibung<textarea name="description" maxLength={1000} rows={3} required /></label>}
      </ActionForm>}
    </section>}
    <div className="settings-grid">
      {mode === 'maintenance' ? tasks?.items.map((task) => <OperationCard key={task.id} task={task} root={root} writable={writable} manage={manage} reload={reload} />)
        : repairs?.items.map((repair) => <RepairCard key={repair.id} repair={repair} root={root} writable={writable} reload={reload} />)}
    </div>
    {(mode === 'maintenance' ? tasks?.items.length === 0 : repairs?.items.length === 0) && <p className="muted">Es gibt hier noch keine Einträge.</p>}
    {(mode === 'maintenance' ? tasks?.next : repairs?.next) && <button className="button secondary" onClick={() => {
      if (mode === 'maintenance' && tasks?.next) void api<List<Task>>(`${root}/maintenance?after=${tasks.next}`)
        .then((response) => setTasks({ items: [...tasks.items, ...response.items], next: response.next }))
        .catch((issue: unknown) => setError(errorMessage(issue)));
      if (mode === 'repairs' && repairs?.next) void api<List<Repair>>(`${root}/repairs?after=${repairs.next}`)
        .then((response) => setRepairs({ items: [...repairs.items, ...response.items], next: response.next }))
        .catch((issue: unknown) => setError(errorMessage(issue)));
    }}>Weitere Einträge</button>}
  </div>;
}
