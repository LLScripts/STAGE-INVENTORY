import { useEffect, useRef, useState } from 'react';
import { Download, Package, Plus, Printer, Tags, X } from 'lucide-react';
import { brotherMedia, labelFields } from '@stage/shared';
import type { Asset, BrotherMedia, Category, LabelField, LabelLayout, LabelNode, LabelNodeKind, LabelTemplate } from '@stage/shared';
import { api, apiRaw, errorMessage, timeLabel } from './api';
import type { Workspace } from './api';
import { CategoryOptions } from './asset-editor';
import { ActionForm, field, Notice } from './forms';

interface Profile { id: string; name: string; media: BrotherMedia; twoColor: boolean; version: string }
interface Agent { id: string; name: string; lastSeen: string | null; discovered: string[] }
interface PrinterInfo {
  id: string; name: string; version: string; agentId: string; profileId: string; queueName: string;
  profile: Profile; agent: { name: string; lastSeen: string | null };
}
interface Job {
  id: string; queueName: string; status: keyof typeof statuses; createdAt: string; resultMessage: string | null;
  snapshot: { assets: { id: string; name: string; inventoryNumber: string; copies: number }[] };
}
const statuses = {
  QUEUED: 'In Warteschlange', CLAIMED: 'Vom Agent übernommen', SUBMITTED: 'An Spooler übergeben', CONFIRMED: 'Ausgabe bestätigt',
  FAILED: 'Fehlgeschlagen', UNKNOWN: 'Ausgabe unklar', CANCELLED: 'Abgebrochen',
};
const nodeLabels: Record<LabelNodeKind, string> = { TEXT: 'Text / Datenfeld', LINE: 'Linie', BARCODE: 'Code 128', QR: 'QR-Code', LOGO: 'Logo' };
const formats = [{ name: 'Kabel', width: 54, height: 17 }, { name: 'Gerät', width: 62, height: 29 },
  { name: 'Rack', width: 60, height: 29 }, { name: 'Case', width: 100, height: 62 }, { name: 'Lager', width: 90, height: 29 }];

function blobDownload(blob: Blob, label: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = label;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function asLogo(file: File) {
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 250 * 1024) return Promise.reject(new Error('PNG oder JPEG bis 250 KB wählen.'));
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result)));
    reader.addEventListener('error', () => reject(new Error('Logo konnte nicht geladen werden.')));
    reader.readAsDataURL(file);
  });
}

function Design({ value, update }: { value: LabelLayout; update: (value: LabelLayout) => void }) {
  const [picked, setPicked] = useState(0);
  const [error, setError] = useState('');
  const drag = useRef<{ index: number; pointerX: number; pointerY: number; x: number; y: number; scale: number }>(null);
  const area = useRef<HTMLDivElement>(null);
  const active = value.elements[picked];
  const change = (index: number, patch: Partial<LabelNode>) => update({
    ...value, elements: value.elements.map((element, position) => position === index ? { ...element, ...patch } : element),
  });
  const numeric = (key: 'x' | 'y' | 'width' | 'height' | 'size', label: string) => <label key={key}>{label}<input type="number" step=".1" min={0} max={1000}
    value={active?.[key] ?? (key === 'size' ? 8 : 0)} onChange={(event) => {
      if (Number.isFinite(event.target.valueAsNumber)) change(picked, { [key]: event.target.valueAsNumber });
    }} /></label>;

  return <section className="panel"><h2><Tags size={19} /> Gestaltung</h2>
    <div className="button-row">{formats.map((format) => <button key={format.name} className="button secondary" onClick={() => update({
      ...value, width: format.width, height: format.height, elements: value.elements.map((element) => ({
        ...element, x: Math.round(element.x * format.width / value.width * 10) / 10,
        y: Math.round(element.y * format.height / value.height * 10) / 10,
        width: Math.round(element.width * format.width / value.width * 10) / 10,
        height: Math.round(element.height * format.height / value.height * 10) / 10,
      })),
    })}>{format.name} {format.width} × {format.height}</button>)}</div>
    <div className="field-pair">
      <label>Breite (mm)<input type="number" step=".1" min={12} max={1000} value={value.width}
        onChange={(event) => update({ ...value, width: event.target.valueAsNumber || 12 })} /></label>
      <label>Höhe (mm)<input type="number" step=".1" min={12} max={1000} value={value.height}
        onChange={(event) => update({ ...value, height: event.target.valueAsNumber || 12 })} /></label>
    </div>
    <div className="label-workspace">
      <div className="label-canvas" ref={area} style={{ aspectRatio: `${value.width}/${value.height}` }}
        onPointerMove={(event) => {
          const moving = drag.current;
          if (!moving) return;
          const element = value.elements[moving.index];
          if (!element) return;
          const x = Math.max(0, Math.min(value.width - element.width, moving.x + (event.clientX - moving.pointerX) * moving.scale));
          const y = Math.max(0, Math.min(value.height - element.height, moving.y + (event.clientY - moving.pointerY) * moving.scale));
          change(moving.index, { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
        }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        {value.elements.map((element, index) => <button className="label-element" key={index} aria-pressed={picked === index}
          style={{
            left: `${element.x / value.width * 100}%`, top: `${element.y / value.height * 100}%`,
            width: `${element.width / value.width * 100}%`, height: `${element.height / value.height * 100}%`,
            color: element.color === 'RED' ? '#b40000' : '#151515',
          }}
          onClick={() => setPicked(index)} onPointerDown={(event) => {
            const size = area.current?.getBoundingClientRect();
            if (!size) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setPicked(index);
            drag.current = { index, pointerX: event.clientX, pointerY: event.clientY, x: element.x, y: element.y, scale: value.width / size.width };
          }}>{element.field ? labelFields[element.field] : element.text ?? nodeLabels[element.kind]}</button>)}
      </div>
    </div>
    {error && <Notice error>{error}</Notice>}
    <div className="button-row">{Object.entries(nodeLabels).map(([kind, label]) => <button key={kind} className="button secondary"
      onClick={() => {
        setPicked(value.elements.length);
        update({ ...value, elements: [...value.elements, { kind: kind as LabelNodeKind, x: 2, y: 3,
          width: Math.max(2, Math.min(20, value.width - 4)), height: kind === 'LINE' ? .4 : Math.max(1, Math.min(10, value.height - 5)),
          ...(kind === 'TEXT' && { field: 'name' }), size: 8,
        }] });
      }}><Plus size={14} /> {label}</button>)}</div>
    {active && <div className="editor-group">
      <div className="page-toolbar"><h2>{nodeLabels[active.kind]}</h2><button className="icon-button" aria-label="Element entfernen"
        onClick={() => { update({ ...value, elements: value.elements.filter((_, position) => position !== picked) }); setPicked(0); }}><X size={16} /></button></div>
      <div className="field-pair">{numeric('x', 'Abstand links (mm)')}{numeric('y', 'Abstand oben (mm)')}
        {numeric('width', 'Elementbreite (mm)')}{numeric('height', 'Elementhöhe (mm)')}</div>
      {active.kind === 'TEXT' && <>
        <label>Datenfeld<select value={active.field ?? ''} onChange={(event) => {
          const next = event.target.value as LabelField | '';
          if (next) change(picked, { field: next });
          else {
            const { field: unused, ...withoutField } = active;
            void unused;
            update({ ...value, elements: value.elements.map((element, index) => index === picked ? withoutField : element) });
          }
        }}><option value="">Fester Text</option>
          {Object.entries(labelFields).map(([key, title]) => <option value={key} key={key}>{title}</option>)}
        </select></label>
        {!active.field && <label>Text<input value={active.text ?? ''} maxLength={500} onChange={(event) => change(picked, { text: event.target.value })} /></label>}
        {numeric('size', 'Schriftgröße (pt)')}
      </>}
      {(active.kind === 'TEXT' || active.kind === 'LINE') && <label>Farbe<select value={active.color ?? 'BLACK'}
        onChange={(event) => change(picked, { color: event.target.value as 'BLACK' | 'RED' })}><option value="BLACK">Schwarz</option><option value="RED">Rot</option></select></label>}
      {active.kind === 'LOGO' && <label>Bilddatei<input type="file" accept="image/png,image/jpeg" onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void asLogo(file).then((logo) => { setError(''); change(picked, { logo }); })
          .catch((issue: unknown) => setError(issue instanceof Error ? issue.message : 'Logo konnte nicht geladen werden.'));
      }} /></label>}
    </div>}
  </section>;
}

export function PrintSetup({ root, initial, manage }: { root: string; initial: PrinterInfo[]; manage: boolean }) {
  const [printers, setPrinters] = useState(initial);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [pairing, setPairing] = useState('');
  const [editing, setEditing] = useState<PrinterInfo>();
  const [profileEdit, setProfileEdit] = useState<Profile>();
  const [activeAgent, setActiveAgent] = useState('');
  const [error, setError] = useState('');
  const refresh = async () => {
    const [queues, history, rolls, connected] = await Promise.all([
      api<PrinterInfo[]>(`${root}/printers`), api<Job[]>(`${root}/print/jobs`),
      api<Profile[]>(`${root}/labels/profiles`), manage ? api<Agent[]>(`${root}/agents`) : [],
    ]);
    setPrinters(queues); setJobs(history); setProfiles(rolls); setAgents(connected);
  };

  useEffect(() => {
    const controller = new AbortController();
    const settings = { signal: controller.signal };
    void Promise.all([
      api<Job[]>(`${root}/print/jobs`, settings), api<Profile[]>(`${root}/labels/profiles`, settings),
      manage ? api<Agent[]>(`${root}/agents`, settings) : [],
    ]).then(([history, rolls, connected]) => { if (!controller.signal.aborted) {
      setJobs(history); setProfiles(rolls); setAgents(connected);
    } }).catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [root, manage]);

  function action(job: Job, action: 'cancel' | 'confirm' | 'retry') {
    const prompt = action === 'cancel' ? 'Diesen Auftrag abbrechen?' : action === 'confirm'
      ? 'Die physische Ausgabe bestätigen?' : 'Den Auftrag erneut drucken? Prüfe zuerst, ob er bereits ausgegeben wurde.';
    if (!window.confirm(prompt)) return;
    void api(`${root}/print/jobs/${job.id}/${action}`, { method: 'POST', operationId: crypto.randomUUID() }).then(refresh)
      .catch((issue: unknown) => setError(errorMessage(issue)));
  }

  return <div className="page-stack">
    {error && <Notice error>{error}</Notice>}
    <div className="settings-grid">
      {manage && <>
        <section className="panel"><h2>Print Agents</h2>
          <ActionForm compact label="Einmalcode erstellen" onAction={async (form) => {
            const result = await api<{ pairing: string }>(`${root}/agents`, { method: 'POST', body: { name: field(form, 'agent') } });
            setPairing(result.pairing);
            await refresh();
          }}><label>Agentname<input name="agent" maxLength={100} required /></label></ActionForm>
          {pairing && <div className="secret-box"><p>Einmalcode, zehn Minuten gültig. Nutze am Windows-PC <code>StagePrintAgent pair &lt;HTTPS-Adresse&gt;</code>.</p>
            <code>{pairing}</code><button className="text-button" onClick={() => setPairing('')}>Ausblenden</button></div>}
          <ul className="entry-list">{agents.map((agent) => <li key={agent.id}>
            <div><strong>{agent.name}</strong><small>{agent.lastSeen ? timeLabel(agent.lastSeen) : 'Wartet auf Kopplung'}</small>
              <small>{agent.discovered.join(', ')}</small></div>
            <button className="button secondary" onClick={() => {
              if (!window.confirm('Diesen Print Agent widerrufen?')) return;
              void api(`${root}/agents/${agent.id}`, { method: 'DELETE' }).then(refresh).catch((issue: unknown) => setError(errorMessage(issue)));
            }}>Widerrufen</button>
          </li>)}</ul>
        </section>
        <section className="panel"><h2>Rollenprofile</h2>
          <ActionForm key={profileEdit?.id ?? 'new'} compact label={profileEdit ? 'Profil speichern' : 'Rollenprofil anlegen'} onAction={async (form) => {
            await api(profileEdit ? `${root}/labels/profiles/${profileEdit.id}` : `${root}/labels/profiles`, {
              method: profileEdit ? 'PATCH' : 'POST', ...(profileEdit && { version: profileEdit.version }),
              body: { name: field(form, 'name'), media: field(form, 'media'), twoColor: form.has('red') },
            });
            setProfileEdit(undefined);
            await refresh();
          }}>
            <label>Name<input name="name" required maxLength={100} defaultValue={profileEdit?.name} /></label>
            <label>Rolle<select name="media" defaultValue={profileEdit?.media ?? 'DK11209'}>
              {Object.entries(brotherMedia).map(([key, media]) => <option key={key} value={key}>
                {key.replace('DK', 'DK-')} · {media.width} mm{media.length && ` × ${media.length} mm`}
              </option>)}
            </select></label>
            <label className="checkbox"><input type="checkbox" name="red" defaultChecked={profileEdit?.twoColor} /> Schwarz-Rot auf DK-22251</label>
          </ActionForm>
          {profileEdit && <button className="text-button" onClick={() => setProfileEdit(undefined)}>Bearbeitung abbrechen</button>}
          <ul className="entry-list">{profiles.map((profile) => <li key={profile.id}>
            <div><strong>{profile.name}</strong><small>{profile.media} · {profile.twoColor ? 'Schwarz-Rot' : 'Schwarz'}</small></div>
            <button className="button secondary" onClick={() => setProfileEdit(profile)}>Bearbeiten</button>
          </li>)}</ul>
          <p className="muted">Die Druckergebnisse hängen von der eingelegten Rolle und dem QL-800 ab. Physische Abnahme siehe Projektstatus.</p>
        </section>
        <section className="panel"><h2>Drucker</h2>
          <ActionForm key={editing?.id ?? 'new'} compact label={editing ? 'Drucker speichern' : 'Drucker verbinden'} onAction={async (form) => {
            await api(editing ? `${root}/printers/${editing.id}` : `${root}/printers`, {
              method: editing ? 'PATCH' : 'POST', ...(editing && { version: editing.version }),
              body: { name: field(form, 'name'), queueName: field(form, 'queue'), agentId: field(form, 'agent'),
                profileId: field(form, 'profile'), confirmMedia: form.has('confirm') },
            });
            setEditing(undefined); setActiveAgent(''); await refresh();
          }}>
            <label>Name<input name="name" required defaultValue={editing?.name} maxLength={100} /></label>
            <label>Agent<select name="agent" value={activeAgent} onChange={(event) => setActiveAgent(event.target.value)} required>
              <option value="">Agent wählen</option>{agents.map((agent) => <option value={agent.id} key={agent.id}>{agent.name}</option>)}
            </select></label>
            <label>Windows-Warteschlange<select name="queue" key={activeAgent} defaultValue={editing?.queueName ?? ''} required>
              <option value="">Warteschlange wählen</option>
              {agents.find(({ id }) => id === activeAgent)?.discovered.map((queue) => <option key={queue}>{queue}</option>)}
            </select></label>
            <label>Rollenprofil<select name="profile" defaultValue={editing?.profileId ?? ''} required>
              <option value="">Profil wählen</option>{profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
            </select></label>
            <label className="checkbox"><input type="checkbox" name="confirm" required /> Eingelegte Rolle vor Ort geprüft</label>
          </ActionForm>
          {editing && <button className="text-button" onClick={() => { setEditing(undefined); setActiveAgent(''); }}>Bearbeitung abbrechen</button>}
          <ul className="entry-list">{printers.map((printer) => <li key={printer.id}>
            <div><strong>{printer.name}</strong><small>{printer.queueName} · {printer.profile.name}</small></div>
            <button className="button secondary" onClick={() => { setActiveAgent(printer.agentId); setEditing(printer); }}>Rolle wechseln</button>
          </li>)}</ul>
        </section>
      </>}
    </div>
    <section className="panel">
      <div className="page-toolbar"><h2><Printer size={19} /> Druckwarteschlange und Verlauf</h2>
        <button className="button secondary" onClick={() => void refresh().catch((issue: unknown) => setError(errorMessage(issue)))}>Aktualisieren</button></div>
      {!jobs.length && <p className="muted">Es gibt noch keine Druckaufträge.</p>}
      <ul className="entry-list">{jobs.map((job) => <li key={job.id}>
        <div><strong>{statuses[job.status]}</strong><small>{job.queueName} · {timeLabel(job.createdAt)}</small>
          <small>{job.snapshot.assets.map(({ name, copies }) => `${name} ×${copies}`).join(', ')}</small>
          {job.resultMessage && <small>{job.resultMessage}</small>}</div>
        <div className="button-row">
          {job.status === 'QUEUED' && <button className="button secondary" onClick={() => action(job, 'cancel')}>Abbrechen</button>}
          {['SUBMITTED', 'UNKNOWN'].includes(job.status) && <button className="button secondary" onClick={() => action(job, 'confirm')}>Ausgabe bestätigen</button>}
          {['SUBMITTED', 'CONFIRMED', 'UNKNOWN', 'FAILED'].includes(job.status) && <button className="button secondary" onClick={() => action(job, 'retry')}>Nachdrucken</button>}
        </div>
      </li>)}</ul>
    </section>
  </div>;
}

export function LabelPage({ workspace, initial }: { workspace: Workspace; initial?: Asset }) {
  const root = `/workspaces/${workspace.id}`;
  const manage = workspace.permissions.includes('inventory.manage');
  const printerAdmin = workspace.permissions.includes('workspace.manage');
  const canPrint = workspace.permissions.includes('print.use');
  const [standard, setStandard] = useState<LabelLayout>();
  const [layout, setLayout] = useState<LabelLayout>();
  const [templates, setTemplates] = useState<LabelTemplate[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [template, setTemplate] = useState<LabelTemplate>();
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [mode, setMode] = useState<'design' | 'queue'>('design');
  const [results, setResults] = useState<Asset[]>([]);
  const [assets, setAssets] = useState<Asset[]>(initial ? [initial] : []);
  const [preview, setPreview] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const operation = useRef<{ signature: string; key: string }>(null);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([
      api<{ standard: LabelLayout; items: LabelTemplate[] }>(`${root}/labels/templates`, options),
      api<Category[]>(`${root}/categories`, options), canPrint ? api<PrinterInfo[]>(`${root}/printers`, options) : [],
    ]).then(([data, catalog, queues]) => {
      if (controller.signal.aborted) return;
      setStandard(data.standard); setLayout(data.standard); setTemplates(data.items); setCategories(catalog); setPrinters(queues);
    }).catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [root, canPrint]);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function render(format: 'png' | 'pdf', download: boolean) {
    const asset = assets[0];
    if (!asset || !layout) return;
    const response = await apiRaw(`${root}/labels/render`, { method: 'POST', body: { assetId: asset.id, layout, format } });
    const blob = await response.blob();
    if (download) blobDownload(blob, `${asset.inventoryNumber}.${format}`);
    else setPreview(URL.createObjectURL(blob));
  }

  function run(format: 'png' | 'pdf', download: boolean) {
    void render(format, download).catch((issue: unknown) => setError(errorMessage(issue)));
  }

  return <div className="page-stack">
    <header className="page-heading"><h1>{mode === 'design' ? 'Label Studio' : 'Druckcenter'}</h1><p>{workspace.name}</p></header>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    {canPrint && <div className="segmented" aria-label="Druckansicht">
      <button aria-pressed={mode === 'design'} onClick={() => setMode('design')}>Label Studio</button>
      <button aria-pressed={mode === 'queue'} onClick={() => setMode('queue')}>Druckcenter</button>
    </div>}
    {mode === 'queue' && <PrintSetup root={root} initial={printers} manage={printerAdmin} />}
    {mode === 'design' && <div className="settings-grid">
      <div className="page-stack">
        <section className="panel"><h2><Tags size={19} /> Vorlage</h2>
          <label>Gespeicherte Vorlage<select value={template?.id ?? ''} onChange={(event) => {
            const selected = templates.find(({ id }) => id === event.target.value);
            setTemplate(selected); setLayout(selected?.layout ?? standard);
          }}>
            <option value="">Standard</option>{templates.map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}
          </select></label>
          {manage && layout && <ActionForm key={template?.id ?? 'new'} compact label="Vorlage speichern" onAction={async (form) => {
            const saved = await api<LabelTemplate>(template ? `${root}/labels/templates/${template.id}` : `${root}/labels/templates`, {
              method: template ? 'PATCH' : 'POST', ...(template && { version: template.version }),
              body: { name: field(form, 'name'), categoryId: field(form, 'categoryId') || null, layout },
            });
            setTemplate(saved); setTemplates([...templates.filter(({ id }) => id !== saved.id), saved]);
            setNotice('Vorlage gespeichert.');
          }}>
            <label>Vorlagenname<input name="name" defaultValue={template?.name} required maxLength={100} /></label>
            <label>Standard für Kategorie<select name="categoryId" defaultValue={template?.categoryId ?? ''}>
              <option value="">Keine Zuordnung</option><CategoryOptions categories={categories} />
            </select></label>
          </ActionForm>}
          {manage && template && <button className="text-button" onClick={() => {
            if (!window.confirm('Diese Vorlage archivieren?')) return;
            void api(`${root}/labels/templates/${template.id}`, { method: 'DELETE', version: template.version }).then(() => {
              setTemplates(templates.filter(({ id }) => id !== template.id)); setTemplate(undefined); setLayout(standard);
            }).catch((issue: unknown) => setError(errorMessage(issue)));
          }}>Vorlage archivieren</button>}
        </section>
        {manage && layout && <Design value={layout} update={setLayout} />}
      </div>
      <div className="page-stack">
        <section className="panel"><h2><Package size={19} /> Gegenstände</h2>
          <ActionForm compact label="Gegenstände suchen" onAction={async (form) => {
            setResults((await api<{ items: Asset[] }>(`${root}/assets?limit=30&q=${encodeURIComponent(field(form, 'search'))}`)).items);
          }}><label>Name oder Inventarnummer<input name="search" maxLength={100} required /></label></ActionForm>
          <ul className="entry-list">{results.filter((result) => !assets.some(({ id }) => id === result.id)).map((item) => <li key={item.id}>
            <div>{item.name}<small>{item.inventoryNumber}</small></div>
            <button className="button secondary" onClick={() => setAssets([...assets, item])}>Hinzufügen</button>
          </li>)}</ul>
          <ul className="entry-list">{assets.map((item) => <li key={item.id}>
            <div><strong>{item.name}</strong><small>{item.inventoryNumber}</small></div>
            <button className="icon-button" aria-label={`${item.name} entfernen`} onClick={() => setAssets(assets.filter(({ id }) => id !== item.id))}><X size={16} /></button>
          </li>)}</ul>
        </section>
        <section className="panel"><h2>Vorschau und Export</h2>
          <div className="button-row">
            <button className="button secondary" disabled={!assets.length || !layout} onClick={() => run('png', false)}>Vorschau erstellen</button>
            <button className="button secondary" disabled={!assets.length || !layout} onClick={() => run('png', true)}><Download size={16} /> PNG</button>
            <button className="button secondary" disabled={!assets.length || !layout} onClick={() => run('pdf', true)}><Download size={16} /> PDF</button>
          </div>
          {preview && <img className="label-preview" src={preview} alt="Gerendertes Etikett" />}
          {canPrint && printers.length > 0 && <ActionForm compact label="Druckauftrag erstellen" onAction={async (form) => {
            if (!assets.length) return;
            const copies = field(form, 'copies');
            const body = { printerId: field(form, 'printer'), assetIds: assets.map(({ id }) => id),
              ...(template && { templateId: template.id }), ...(copies && { copies: Number(copies) }) };
            const signature = JSON.stringify(body);
            if (operation.current?.signature !== signature) operation.current = { signature, key: crypto.randomUUID() };
            await api(`${root}/print/jobs`, { method: 'POST', operationId: operation.current.key, body });
            operation.current = null;
            setNotice('Druckauftrag in die Warteschlange gestellt.');
            setMode('queue');
          }}>
            <label>Drucker<select name="printer" required><option value="">Auswählen</option>
              {printers.map((printer) => <option value={printer.id} key={printer.id}>{printer.name} · {printer.profile.name}</option>)}
            </select></label>
            <label>Kopien pro Gegenstand<input name="copies" type="number" min={1} max={10} placeholder="Standard des Gegenstands" /></label>
            <p className="muted">Der Druck verwendet die gespeicherte Vorlage oder die Standardvorlage der Kategorie.</p>
          </ActionForm>}
          {canPrint && !printers.length && <p className="muted">Verbinde einen Print Agent und einen Drucker im Druckcenter.</p>}
        </section>
      </div>
    </div>}
  </div>;
}

export function PublicLink({ root, asset }: { root: string; asset: Asset }) {
  const path = `${root}/assets/${asset.id}/public-link`;
  const [state, setState] = useState<{ url: string | null; fields: string[] }>();
  const [error, setError] = useState('');
  const options = { name: 'Bezeichnung', manufacturer: 'Hersteller', model: 'Modell', description: 'Beschreibung', type: 'Typ' };
  return <details className="editor-group" onToggle={(event) => {
    if (event.currentTarget.open && !state) void api<typeof state>(path).then(setState).catch((issue: unknown) => setError(errorMessage(issue)));
  }}><summary>Öffentlicher QR-Link</summary>
    {error && <Notice error>{error}</Notice>}
    {state && <>
      {state.url ? <div className="secret-box"><a href={state.url} target="_blank" rel="noreferrer">{state.url}</a>
        <button className="button secondary" onClick={() => {
          if (!window.confirm('Den öffentlichen Link widerrufen?')) return;
          void api(path, { method: 'DELETE' }).then(() => setState({ url: null, fields: [] })).catch((issue: unknown) => setError(errorMessage(issue)));
        }}>Link widerrufen</button></div> : <p className="muted">Die öffentliche Ansicht ist deaktiviert.</p>}
      <ActionForm compact key={state.fields.join(',')} label={state.url ? 'Freigabe aktualisieren' : 'Öffentlichen Link aktivieren'} onAction={async (form) => {
        const fields = form.getAll('field');
        if (!window.confirm('Die ausgewählten Felder für Personen mit dem QR-Link sichtbar machen?')) return;
        setState(await api(path, { method: 'PUT', body: { fields } }));
      }}>
        <div className="check-list">{Object.entries(options).map(([key, label]) => <label className="checkbox" key={key}>
          <input type="checkbox" name="field" value={key} defaultChecked={state.fields.includes(key) || !state.url && key === 'name'} />{label}
        </label>)}</div>
      </ActionForm>
    </>}
  </details>;
}
