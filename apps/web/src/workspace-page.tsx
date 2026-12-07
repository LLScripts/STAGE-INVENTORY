import { useCallback, useEffect, useState } from 'react';
import { Building2, KeyRound, ListChecks, LockKeyhole, Shield, Users } from 'lucide-react';
import { api, errorMessage, timeLabel } from './api';
import type { Account, Workspace } from './api';
import { BrandingEditor } from './dashboard';
import type { BrandStyle } from './dashboard';
import { ActionForm, CodeField, field, Notice, PasswordField } from './forms';

interface Role { id: string; name: string; permissions: string[]; systemCode: string | null; version: string }
interface Member { id: string; displayName: string; username: string; role: Role; version: string; owner: boolean }
interface Key { id: string; name: string; scope: string[]; expiresAt: string; revokedAt: string | null }
interface Invitation { id: string; username: string; expiresAt: string; revokedAt: string | null; usedAt: string | null }
interface Entry { id: string; action: string; createdAt: string }
interface WorkspaceData { roles: Role[]; members: Member[]; keys: Key[]; invitations: Invitation[]; audit: Entry[] }

const grantLabels: Record<string, string> = {
  'inventory.read': 'Inventar lesen', 'inventory.write': 'Inventar bearbeiten', 'inventory.manage': 'Inventar verwalten',
  'workspace.manage': 'Bereich verwalten', 'print.use': 'Drucken',
};
const auditLabels: Record<string, string> = {
  'workspace.created': 'Bereich erstellt', 'workspace.updated': 'Bereich geändert',
  'member.role_changed': 'Mitgliedsrolle geändert', 'member.revoked': 'Mitglied entfernt',
  'invitation.created': 'Einladung erstellt', 'invitation.accepted': 'Einladung angenommen',
  'invitation.revoked': 'Einladung widerrufen', 'role.created': 'Rolle erstellt',
  'role.changed': 'Rolle geändert', 'role.deleted': 'Rolle gelöscht',
  'api_key.created': 'API-Schlüssel erstellt', 'api_key.revoked': 'API-Schlüssel widerrufen',
};

function Grants({ options, selected = [] }: { options: string[]; selected?: string[] }) {
  return <div className="check-list">{options.map((grant) => <label key={grant} className="checkbox">
    <input type="checkbox" name="grant" value={grant} defaultChecked={selected.includes(grant)} />{grantLabels[grant] ?? grant}
  </label>)}</div>;
}

function RoleSelect({ roles, selected }: { roles: Role[]; selected?: string }) {
  return <label>Rolle<select name="roleId" defaultValue={selected ?? ''} required>
    <option value="" disabled>Rolle auswählen</option>
    {roles.map((role) => <option value={role.id} key={role.id}>{role.name}</option>)}
  </select></label>;
}

export function WorkspacePage({ workspace, account, reload, onSelect, onBrand }: {
  workspace: Workspace; account: Account; reload: () => Promise<void>; onSelect: (id: string) => void; onBrand: (style: BrandStyle) => void;
}) {
  const base = `/workspaces/${workspace.id}`;
  const manage = workspace.permissions.includes('workspace.manage');
  const canRead = workspace.permissions.includes('inventory.read');
  const [data, setData] = useState<WorkspaceData>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [secret, setSecret] = useState('');
  const [editing, setEditing] = useState<Role>();

  const read = useCallback(async (signal?: AbortSignal): Promise<WorkspaceData> => {
    const options = signal ? { signal } : {};
    const [roles, members, keys, invitations, audit] = await Promise.all([
      manage ? api<Role[]>(`${base}/roles`, options) : [],
      manage ? api<Member[]>(`${base}/members`, options) : [],
      canRead ? api<Key[]>(`${base}/api-keys`, options) : [],
      manage && workspace.kind === 'SHARED' ? api<Invitation[]>(`${base}/invitations`, options) : [],
      manage ? api<{ items: Entry[] }>(`${base}/audit`, options).then((response) => response.items) : [],
    ]);
    return { roles, members, keys, invitations, audit };
  }, [base, manage, canRead, workspace.kind]);

  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal).then(setData).catch((issue: unknown) => {
      if (!controller.signal.aborted) setError(errorMessage(issue));
    });
    return () => controller.abort();
  }, [read]);

  async function mutate(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown, version?: string) {
    await api(path, { method, body, ...(version && { version }) });
    setData(await read());
  }

  function remove(path: string, prompt: string, version?: string) {
    if (!window.confirm(prompt)) return;
    void mutate(path, 'DELETE', undefined, version).catch((issue: unknown) => setError(errorMessage(issue)));
  }

  const isOwner = data?.members.some((member) => member.owner && member.id === account.id);

  return <div className="page-stack">
    <header className="page-heading"><h1>Bereiche</h1><p>Zugriff und Zusammenarbeit im Bereich {workspace.name}</p></header>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    {secret && <div className="secret-box"><p>Dieser Code wird nur jetzt angezeigt.</p>
      <code>{secret}</code><div className="button-row">
        <button className="button secondary" onClick={() => void navigator.clipboard.writeText(secret).then(
          () => setNotice('Code kopiert.'), () => setError('Der Code konnte nicht kopiert werden.'),
        )}>Kopieren</button>
        <button className="button secondary" onClick={() => setSecret('')}>Ausblenden</button>
      </div>
    </div>}
    <div className="settings-grid">
      {manage && <BrandingEditor workspace={workspace} onSave={onBrand} />}
      <section className="panel"><h2><Building2 size={19} /> Aktiver Bereich</h2>
        {manage ? <ActionForm compact key={workspace.version} label="Namen speichern" onAction={async (form) => {
          await mutate(base, 'PATCH', { name: field(form, 'name') }, workspace.version);
          await reload();
        }}><label>Name<input name="name" defaultValue={workspace.name} maxLength={100} required /></label></ActionForm>
          : <p>{workspace.name}</p>}
        {isOwner && <button className="text-button" onClick={() => {
          if (!window.confirm('Diesen Bereich archivieren? Seine Daten bleiben gespeichert.')) return;
          void api(base, { method: 'DELETE', version: workspace.version }).then(reload).catch((issue: unknown) => setError(errorMessage(issue)));
        }}>Bereich archivieren</button>}
      </section>
      <section className="panel"><h2><Building2 size={19} /> Neuer Bereich</h2>
        <ActionForm compact label="Bereich anlegen" onAction={async (form) => {
          const created = await api<Workspace>('/workspaces', { method: 'POST', body: { name: field(form, 'name'), kind: field(form, 'kind') } });
          await reload();
          onSelect(created.id);
        }}>
          <label>Name<input name="name" required maxLength={100} /></label>
          <label>Art<select name="kind"><option value="SHARED">Gemeinsam</option><option value="PRIVATE">Privat</option></select></label>
        </ActionForm>
      </section>
      <section className="panel"><h2><LockKeyhole size={19} /> Änderungen bestätigen</h2>
        <ActionForm compact label="Identität bestätigen" onAction={async (form) => {
          await api('/auth/reauthenticate', { method: 'POST', session: false, body: {
            password: field(form, 'password'), ...(account.totpEnabled && { code: field(form, 'code') }),
          } });
          setNotice('Identität für fünf Minuten bestätigt.');
        }}>
          <PasswordField />{account.totpEnabled && <CodeField />}
        </ActionForm>
      </section>
      <section className="panel"><h2><Users size={19} /> Einladung annehmen</h2>
        <ActionForm compact label="Einladung annehmen" onAction={async (form) => {
          await api('/invitations/accept', { method: 'POST', body: { token: field(form, 'token') } });
          await reload();
          setNotice('Der eingeladene Bereich ist jetzt in der Bereichsauswahl verfügbar.');
        }}><label>Einladungscode<input name="token" required minLength={32} maxLength={128} /></label></ActionForm>
      </section>
      {data && manage && workspace.kind === 'SHARED' && <section className="panel"><h2><Users size={19} /> Einladungen</h2>
        <ActionForm compact label="Einladung erstellen" onAction={async (form) => {
          const result = await api<{ token: string }>(`${base}/invitations`, { method: 'POST', body: {
            username: field(form, 'username'), roleId: field(form, 'roleId'),
          } });
          setSecret(result.token);
          setData(await read());
        }}>
          <label>Benutzername<input name="username" required minLength={3} maxLength={64} /></label>
          <RoleSelect roles={data.roles} />
        </ActionForm>
        <ul className="entry-list">{data.invitations.map((invite) => <li key={invite.id}>
          <div><strong>{invite.username}</strong><small>{invite.usedAt ? 'Angenommen' : invite.revokedAt ? 'Widerrufen' : `Gültig bis ${timeLabel(invite.expiresAt)}`}</small></div>
          {!invite.usedAt && !invite.revokedAt && <button className="button secondary" onClick={() => remove(`${base}/invitations/${invite.id}`, 'Einladung widerrufen?')}>Widerrufen</button>}
        </li>)}</ul>
      </section>}
      {data && isOwner && <section className="panel"><h2><Shield size={19} /> Rollen</h2>
        <ActionForm key={editing?.id ?? 'new'} compact label={editing ? 'Rolle speichern' : 'Rolle anlegen'} onAction={async (form) => {
          await mutate(editing ? `${base}/roles/${editing.id}` : `${base}/roles`, editing ? 'PATCH' : 'POST',
            { name: field(form, 'name'), permissions: form.getAll('grant') }, editing?.version);
          setEditing(undefined);
        }}>
          <label>Name<input name="name" maxLength={64} defaultValue={editing?.name} required /></label>
          <Grants options={Object.keys(grantLabels)} {...(editing && { selected: editing.permissions })} />
        </ActionForm>
        {editing && <button className="text-button" onClick={() => setEditing(undefined)}>Bearbeitung abbrechen</button>}
        <ul className="entry-list">{data.roles.map((role) => <li key={role.id}>
          <strong>{role.name}</strong>{!role.systemCode && <div className="button-row">
            <button className="button secondary" onClick={() => setEditing(role)}>Bearbeiten</button>
            <button className="button secondary" onClick={() => remove(`${base}/roles/${role.id}`, 'Rolle entfernen?', role.version)}>Entfernen</button>
          </div>}
        </li>)}</ul>
      </section>}
      {data && manage && <section className="panel"><h2><Users size={19} /> Mitglieder</h2>
        <ul className="entry-list"><li className="member-count">{data.members.length} {data.members.length === 1 ? 'Mitglied' : 'Mitglieder'}</li>
          {data.members.map((member) => <li key={member.id}>
            <div><strong>{member.displayName}</strong><small>{member.username} · {member.role.name}</small></div>
            {!member.owner && member.id !== account.id && <div className="member-actions">
              <ActionForm key={member.version} compact label="Rolle speichern" onAction={(form) => mutate(
                `${base}/members/${member.id}`, 'PATCH', { roleId: field(form, 'roleId') }, member.version,
              )}><RoleSelect roles={data.roles} selected={member.role.id} /></ActionForm>
              <button className="text-button" onClick={() => remove(`${base}/members/${member.id}`, 'Mitglied aus dem Bereich entfernen?', member.version)}>Entfernen</button>
            </div>}
          </li>)}
        </ul>
      </section>}
      {data && canRead && <section className="panel"><h2><KeyRound size={19} /> API-Schlüssel</h2>
        <ActionForm compact label="Schlüssel erstellen" onAction={async (form) => {
          const key = await api<{ token: string }>(`${base}/api-keys`, { method: 'POST', body: {
            name: field(form, 'name'), days: Number(field(form, 'days')), scope: form.getAll('grant'),
          } });
          setSecret(key.token);
          setData(await read());
        }}>
          <label>Name<input name="name" maxLength={100} required /></label>
          <label>Gültigkeit in Tagen<input name="days" type="number" min={1} max={90} defaultValue={30} required /></label>
          <Grants options={workspace.permissions.filter((permission) => permission !== 'workspace.manage')} selected={['inventory.read']} />
        </ActionForm>
        <ul className="entry-list">{data.keys.map((key) => <li key={key.id}>
          <div><strong>{key.name}</strong><small>{key.revokedAt ? 'Widerrufen' : `Gültig bis ${timeLabel(key.expiresAt)}`}</small></div>
          {!key.revokedAt && <button className="button secondary" onClick={() => remove(`${base}/api-keys/${key.id}`, 'API-Schlüssel widerrufen?')}>Widerrufen</button>}
        </li>)}</ul>
      </section>}
    </div>
    {data && manage && <section className="panel"><h2><ListChecks size={19} /> Änderungsprotokoll</h2>
      {!data.audit.length && <p className="muted">Für diesen Bereich gibt es noch keine Einträge.</p>}
      <ul className="entry-list">{data.audit.map((entry) => <li key={entry.id}>
        <strong>{auditLabels[entry.action] ?? entry.action}</strong><time dateTime={entry.createdAt}>{timeLabel(entry.createdAt)}</time>
      </li>)}</ul>
    </section>}
  </div>;
}
