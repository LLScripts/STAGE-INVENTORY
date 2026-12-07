import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { api, errorMessage } from './api';
import { ActionForm, field, Notice, PasswordField } from './forms';

interface User { id: string; username: string; displayName: string; disabledAt: string | null; isSystemAdmin: boolean; version: string }
interface Results { items: User[]; next: string | null }

export function UsersPage() {
  const [users, setUsers] = useState<Results>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<User>();
  const load = async () => setUsers(await api<Results>('/users'));
  useEffect(() => {
    const controller = new AbortController();
    void api<Results>('/users', { signal: controller.signal }).then(setUsers).catch((issue: unknown) => {
      if (!controller.signal.aborted) setError(errorMessage(issue));
    });
    return () => controller.abort();
  }, []);
  return <div className="page-stack">
    <header className="page-heading"><h1>Benutzerverwaltung</h1><p>Konten sperren, freigeben und Passwörter zurücksetzen</p></header>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    <section className="panel"><h2><Users size={19} /> Konten</h2>
      <p className="muted">Bestätige für Änderungen bei Bedarf unter „Bereiche“ erneut deine Identität.</p>
      <ul className="entry-list">{users?.items.map((user) => <li key={user.id}>
        <div><strong>{user.displayName}</strong><small>{user.username} · {user.isSystemAdmin ? 'Systemadmin' : user.disabledAt ? 'Gesperrt' : 'Aktiv'}</small></div>
        {!user.isSystemAdmin && <div className="button-row">
          <button className="button secondary" onClick={() => setSelected(user)}>Passwort zurücksetzen</button>
          <button className="button secondary" onClick={() => {
            if (!window.confirm(user.disabledAt ? 'Konto freigeben?' : 'Konto und aktive Sitzungen sperren?')) return;
            void api(`/users/${user.id}`, { method: 'PATCH', version: user.version, body: { disabled: !user.disabledAt } })
              .then(load).catch((issue: unknown) => setError(errorMessage(issue)));
          }}>{user.disabledAt ? 'Freigeben' : 'Sperren'}</button>
        </div>}
      </li>)}</ul>
      {users?.next && <button className="button secondary" onClick={() => {
        void api<Results>(`/users?after=${users.next}`).then((result) => setUsers({ items: [...users.items, ...result.items], next: result.next }))
          .catch((issue: unknown) => setError(errorMessage(issue)));
      }}>Weitere Konten</button>}
    </section>
    {selected && <section className="panel">
      <h2>Passwort für {selected.username} zurücksetzen</h2>
      <ActionForm compact key={selected.id} label="Neues Passwort setzen" onAction={async (form) => {
        await api(`/users/${selected.id}/reset-password`, { method: 'POST', body: { newPassword: field(form, 'password') } });
        setSelected(undefined);
        setNotice('Passwort geändert und aktive Sitzungen beendet.');
      }}><PasswordField newPassword /></ActionForm>
      <button className="text-button" onClick={() => setSelected(undefined)}>Abbrechen</button>
    </section>}
  </div>;
}
