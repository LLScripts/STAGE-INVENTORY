import { useEffect, useState } from 'react';
import { Archive, ShieldCheck } from 'lucide-react';
import { api, errorMessage, timeLabel } from './api';
import { ActionForm, CodeField, field, Notice, PasswordField } from './forms';

interface BackupState { enabled: boolean; items: string[] }
interface SystemState {
  version: string; uptime: number; database: 'ok'; queued: number; agents: number;
  activity: { action: string; requestId: string; createdAt: string }[];
}
const activityLabels: Record<string, string> = {
  'backup.requested': 'Sicherung angefordert', 'backup.scheduled': 'Geplante Sicherung gestartet',
  'backup.created': 'Sicherung erstellt', 'backup.verified': 'Sicherung geprüft', 'backup.restored': 'Sicherung wiederhergestellt',
};

export function BackupPage({ totp }: { totp: boolean }) {
  const [data, setData] = useState<BackupState>();
  const [system, setSystem] = useState<SystemState>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [action, setAction] = useState<string>();
  const reload = async () => {
    const [backups, status] = await Promise.all([api<BackupState>('/admin/backups'), api<SystemState>('/admin/status')]);
    setData(backups);
    setSystem(status);
  };
  useEffect(() => { void reload().catch((issue: unknown) => setError(errorMessage(issue))); }, []);

  return <div className="page-stack">
    <header className="page-heading"><h1>System und Sicherungen</h1><p>Serverzustand, Druckwarteschlange und verschlüsselte Sicherungen</p></header>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    {system && <section className="panel"><div className="page-toolbar"><h2>Systemstatus</h2>
      <button className="button secondary" onClick={() => void reload().catch((issue: unknown) => setError(errorMessage(issue)))}>Aktualisieren</button>
    </div><dl className="asset-facts">
      <div><dt>Datenbank</dt><dd><strong>Verbunden</strong></dd></div>
      <div><dt>Serverversion</dt><dd><strong>{system.version}</strong></dd></div>
      <div><dt>Laufzeit</dt><dd><strong>{Math.floor(system.uptime / 60)} Min.</strong></dd></div>
      <div><dt>Druckaufträge in Warteschlange</dt><dd><strong>{system.queued}</strong></dd></div>
      <div><dt>Erreichbare Druck-Agents</dt><dd><strong>{system.agents}</strong></dd></div>
    </dl>
    {system.activity.length > 0 && <ul className="entry-list">{system.activity.map((entry) => <li key={`${entry.requestId}-${entry.action}`}>
      <strong>{activityLabels[entry.action] ?? 'Sicherungsvorgang'}</strong><small>{timeLabel(entry.createdAt)}</small>
    </li>)}</ul>}
    </section>}
    {data && !data.enabled && <Notice>Die Serveradministration muss zuerst das Sicherungsziel und den Sicherungsschlüssel einrichten.</Notice>}
    {data?.enabled && <section className="panel">
      <div className="page-toolbar"><h2><Archive size={19} /> Lokale Sicherungen</h2>
        <button className="button primary" onClick={() => { setNotice(''); setAction('create'); }}>Sicherung erstellen</button>
      </div>
      {data.items.length === 0 && <p className="muted">Es gibt noch keine Sicherungen.</p>}
      <ul className="entry-list">{data.items.map((id) => <li key={id}><code>{id}</code>
        <button className="button secondary" onClick={() => { setNotice(''); setAction(id); }}><ShieldCheck size={17} /> Prüfen</button>
      </li>)}</ul>
    </section>}
    {action && <section className="panel">
      <h2>{action === 'create' ? 'Neue Sicherung bestätigen' : 'Sicherung prüfen'}</h2>
      <ActionForm compact key={action} label={action === 'create' ? 'Erstellen' : 'Prüfsummen kontrollieren'} onAction={async (form) => {
        await api('/auth/reauthenticate', { method: 'POST', body: { password: field(form, 'password'), ...(totp && { code: field(form, 'code') }) } });
        const result = await api<{ id: string; files: number }>(action === 'create' ? '/admin/backups' : `/admin/backups/${action}/verify`, { method: 'POST' });
        setNotice(action === 'create' ? `Sicherung ${result.id} wurde erstellt.` : `Sicherung geprüft. ${result.files} Dateien sind gültig.`);
        setAction(undefined);
        await reload();
      }}><PasswordField />{totp && <CodeField />}</ActionForm>
      <button className="text-button" onClick={() => setAction(undefined)}>Abbrechen</button>
    </section>}
    <section className="panel"><h2>Wiederherstellung</h2>
      <p>Die Wiederherstellung startet auf dem Server mit einer leeren Datenbank und einem neuen Datenpfad. Die Serveradministration prüft das Ergebnis und schaltet den Betrieb anschließend im Wartungsfenster um.</p>
    </section>
  </div>;
}
