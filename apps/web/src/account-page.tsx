import { useEffect, useState } from 'react';
import { KeyRound, Monitor, ShieldCheck, UserRound } from 'lucide-react';
import type { UiPreferences } from '@stage/shared';
import { AndroidSettings } from './android-notifications';
import { api, errorMessage, timeLabel } from './api';
import type { Account, Workspace } from './api';
import { ActionForm, CodeField, field, Notice, PasswordField } from './forms';
import { ReleaseSettings } from './release-settings';

interface Session {
  id: string; device: string; updatedAt: string; expiresAt: string; current: boolean;
}
export function AccountPage({ account, reload, onSignedOut, onPreferences, workspace }: {
  account: Account; reload: () => Promise<void>; onSignedOut: () => void;
  onPreferences: (value: UiPreferences) => void; workspace?: Workspace;
}) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [preferences, setPreferences] = useState<UiPreferences>({});
  const [printers, setPrinters] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [enrollment, setEnrollment] = useState<{ secret: string; uri: string }>();
  const [recovery, setRecovery] = useState<string[]>([]);

  const refreshSessions = async () => setSessions(await api<Session[]>('/me/sessions'));
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([api<Session[]>('/me/sessions', options), api<UiPreferences>('/me/preferences', options)])
      .then(([devices, settings]) => { setSessions(devices); setPreferences(settings); })
      .catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!workspace?.permissions.includes('print.use')) { setPrinters([]); return; }
    const controller = new AbortController();
    void api<{ id: string; name: string }[]>(`/workspaces/${workspace.id}/printers`, { signal: controller.signal }).then(setPrinters)
      .catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [workspace]);

  return <div className="page-stack">
    <header className="page-heading"><h1>Mein Konto</h1><p>Profil, Darstellung und Anmeldesicherheit</p></header>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    <div className="settings-grid">
      <AndroidSettings userId={account.id} />
      <ReleaseSettings />
      <section className="panel"><h2><UserRound size={19} /> Profil</h2>
        <ActionForm label="Profil speichern" compact key={account.version} onAction={async (form) => {
          await api('/me', { method: 'PATCH', version: account.version, body: { displayName: field(form, 'displayName') } });
          await reload();
          setNotice('Profil gespeichert.');
        }}>
          <label>Benutzername<input value={account.username} readOnly /></label>
          <label>Anzeigename<input name="displayName" defaultValue={account.displayName} maxLength={100} required /></label>
        </ActionForm>
      </section>
      <section className="panel"><h2><Monitor size={19} /> Darstellung</h2>
        <ActionForm label="Darstellung speichern" compact key={JSON.stringify(preferences)} onAction={async (form) => {
          const values = await api<UiPreferences>('/me/preferences', {
            method: 'PATCH', body: { theme: field(form, 'theme'), density: field(form, 'density') },
          });
          setPreferences(values);
          onPreferences(values);
          setNotice('Darstellung gespeichert.');
        }}>
          <label>Farbschema<select name="theme" defaultValue={preferences.theme ?? 'system'}>
            <option value="system">System</option><option value="dark">Dunkel</option><option value="light">Hell</option>
          </select></label>
          <label>Ansicht<select name="density" defaultValue={preferences.density ?? 'normal'}>
            <option value="normal">Normal</option><option value="compact">Kompakt</option>
          </select></label>
        </ActionForm>
      </section>
      <section className="panel"><h2>Druck nach Erfassung</h2>
        <ActionForm compact key={`${preferences.printAfterSave}|${preferences.defaultPrinterId}|${printers.length}`}
          label="Druckeinstellungen speichern" onAction={async (form) => {
            const printAfterSave = field(form, 'mode');
            const printer = field(form, 'printer');
            const updated = await api<UiPreferences>('/me/preferences', { method: 'PATCH', body: {
              printAfterSave, defaultPrinterId: printer || null,
            } });
            setPreferences(updated); onPreferences(updated); setNotice('Druckeinstellungen gespeichert.');
          }}>
          <label>Nach dem Speichern<select name="mode" defaultValue={preferences.printAfterSave ?? 'ask'}>
            <option value="ask">Etikett anbieten</option><option value="off">Ohne Druckangebot</option><option value="auto">Automatisch in Warteschlange stellen</option>
          </select></label>
          <label>Standarddrucker<select name="printer" defaultValue={preferences.defaultPrinterId ?? ''}>
            <option value="">Kein Standarddrucker</option>{printers.map((printer) => <option value={printer.id} key={printer.id}>{printer.name}</option>)}
          </select></label>
        </ActionForm>
      </section>
      <section className="panel"><h2><ShieldCheck size={19} /> Zwei-Faktor-Anmeldung</h2>
        {recovery.length > 0 && <div className="secret-box">
          <p>Speichere diese einmalig angezeigten Wiederherstellungscodes an einem sicheren Ort.</p>
          <ul>{recovery.map((code) => <li key={code}><code>{code}</code></li>)}</ul>
          <button className="button secondary" onClick={() => setRecovery([])}>Codes ausblenden</button>
        </div>}
        {account.totpEnabled ? <ActionForm key="disable" compact label="Zwei-Faktor-Anmeldung deaktivieren" onAction={async (form) => {
          await api('/auth/totp/disable', { method: 'POST', session: false, body: { password: field(form, 'password'), code: field(form, 'code') } });
          setRecovery([]);
          await reload();
        }}><PasswordField /><CodeField /></ActionForm>
          : enrollment ? <ActionForm key="confirm" compact label="Zwei-Faktor-Anmeldung aktivieren" onAction={async (form) => {
            const result = await api<{ recoveryCodes: string[] }>('/auth/totp/confirm', {
              method: 'POST', session: false, body: { code: field(form, 'code') },
            });
            setEnrollment(undefined);
            setRecovery(result.recoveryCodes);
            await reload();
            await refreshSessions();
          }}>
            <p className="muted">Übertrage diesen geheimen Schlüssel in deine Authenticator-App.</p>
            <div className="secret-box"><code>{enrollment.secret}</code><br /><a href={enrollment.uri}>In Authenticator-App öffnen</a></div>
            <CodeField />
          </ActionForm> : <ActionForm compact label="Einrichtung starten" onAction={async (form) => {
            setEnrollment(await api('/auth/totp/setup', { method: 'POST', session: false, body: { password: field(form, 'password') } }));
          }}><PasswordField /></ActionForm>}
      </section>
      <section className="panel"><h2><KeyRound size={19} /> Passwort ändern</h2>
        <ActionForm compact label="Passwort ändern und abmelden" onAction={async (form) => {
          await api('/auth/password', { method: 'POST', session: false, body: {
            password: field(form, 'password'), newPassword: field(form, 'newPassword'),
            ...(account.totpEnabled && { code: field(form, 'code') }),
          } });
          onSignedOut();
        }}>
          <PasswordField /><PasswordField name="newPassword" label="Neues Passwort" newPassword />
          {account.totpEnabled && <CodeField />}
        </ActionForm>
      </section>
    </div>
    <section className="panel"><h2><Monitor size={19} /> Aktive Sitzungen</h2>
      {sessions.length === 0 && <p className="muted">Keine Sitzungen gefunden.</p>}
      <ul className="entry-list">{sessions.map((session) => <li key={session.id}>
        <div><strong>{session.current ? 'Diese Sitzung' : 'Weitere Sitzung'}</strong>
          <small>{session.device}</small><small>Zuletzt aktiv {timeLabel(session.updatedAt)}</small></div>
        <button className="button secondary" onClick={() => {
          if (!window.confirm('Diese Sitzung wirklich beenden?')) return;
          void api(`/me/sessions/${session.id}`, { method: 'DELETE' })
            .then(session.current ? onSignedOut : refreshSessions)
            .catch((issue: unknown) => setError(errorMessage(issue)));
        }}>Sitzung beenden</button>
      </li>)}</ul>
    </section>
  </div>;
}
