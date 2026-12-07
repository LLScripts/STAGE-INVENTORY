import { useState } from 'react';
import { ArrowLeft, ArrowUpRight, Boxes, ScanLine, ShieldCheck } from 'lucide-react';
import { api } from './api';
import { ActionForm, CodeField, field, Notice, PasswordField } from './forms';
import { clearLogoutPending, logoutPending } from './offline';

export function Brand({ name, logo }: { name?: string | null; logo?: string | null } = {}) {
  return <div className="brand">
    <img alt="" src={logo ?? '/stage.svg'} width="38" height="38" />
    <div><strong>{name ?? <>STAGE <span>INVENTORY</span></>}</strong></div>
  </div>;
}

export function AccessPage({ setup, available, onLogin, onSetup }: {
  setup: boolean; available: boolean; onLogin: () => Promise<void>; onSetup: () => void;
}) {
  const [challenge, setChallenge] = useState<string>();
  const [mode, setMode] = useState<'login' | 'invite'>('login');
  const [notice, setNotice] = useState('');
  return <main className="access-layout">
    <aside className="access-aside">
      <Brand />
      <div className="access-visual" aria-hidden="true">
        <div className="frame frame-outer" /><div className="frame frame-inner" />
        <Boxes className="visual-boxes" size={105} strokeWidth={0.75} />
        <ScanLine className="visual-scan" size={270} strokeWidth={0.35} />
      </div>
      <div className="access-intro">
        <h2>Alles an<br />seinem Platz<span>.</span></h2>
        <div>Verwalte privates und gemeinsames Equipment in eigenen Inventarbereichen.</div>
      </div>
      <span className="access-version">STAGE INVENTORY&nbsp; / &nbsp;0.1.0</span>
    </aside>
    <section className="access-content">
      <div className="access-card">
        <div className="mobile-brand"><Brand /></div>
        <div className="access-icon"><ShieldCheck size={23} aria-hidden="true" /></div>
        <h1>{setup ? 'Ersteinrichtung' : challenge ? 'Anmeldung bestätigen' : mode === 'invite' ? 'Einladung annehmen' : 'Anmelden'}</h1>
        <p className="subtitle">
          {setup ? 'Lege das Administrationskonto und den ersten gemeinsamen Bereich an.'
            : challenge ? 'Verwende einen Code aus deiner Authenticator-App oder einen Wiederherstellungscode.'
              : mode === 'invite' ? 'Gib den Einladungscode ein und erstelle dein Konto.' : 'Melde dich bei deinem Inventar an.'}
        </p>
        {notice && <Notice>{notice}</Notice>}
        {setup ? (available ? <ActionForm label="Einrichtung abschließen" onAction={async (form) => {
          await api('/setup', { method: 'POST', session: false, body: {
            token: field(form, 'token'), username: field(form, 'username'), password: field(form, 'password'),
            displayName: field(form, 'displayName'), workspaceName: field(form, 'workspaceName'),
          } });
          setNotice('Die Einrichtung ist abgeschlossen. Du kannst dich jetzt anmelden.');
          onSetup();
        }}>
          <label>Einrichtungscode<input name="token" type="password" autoComplete="off" required minLength={32} maxLength={128} /></label>
          <div className="field-pair">
            <label>Benutzername<input name="username" autoComplete="username" minLength={3} maxLength={64} pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]+" required /></label>
            <label>Anzeigename<input name="displayName" required maxLength={100} /></label>
          </div>
          <PasswordField newPassword />
          <label>Gemeinsamer Bereich<input name="workspaceName" required maxLength={100} /></label>
        </ActionForm> : <Notice>Die Einrichtung muss auf dem Server mit einem Einrichtungscode aktiviert werden.</Notice>)
          : challenge ? <ActionForm label="Bestätigen" key="confirm" onAction={async (form) => {
            await api('/auth/totp/verify', { method: 'POST', session: false, body: { challenge, code: field(form, 'code') } });
            await onLogin();
          }}><CodeField /></ActionForm>
            : mode === 'invite' ? <ActionForm key="invite" label="Konto erstellen" onAction={async (form) => {
              await api('/invitations/accept', { method: 'POST', session: false, body: {
                token: field(form, 'token'), displayName: field(form, 'displayName'), password: field(form, 'password'),
              } });
              setMode('login');
              setNotice('Dein Konto wurde erstellt. Melde dich mit dem Benutzernamen aus der Einladung an.');
            }}>
              <label>Einladungscode<input name="token" required minLength={32} maxLength={128} /></label>
              <label>Anzeigename<input name="displayName" required maxLength={100} /></label>
              <PasswordField newPassword />
            </ActionForm> : <ActionForm key="login" label="Anmelden" onAction={async (form) => {
              if (await logoutPending().catch(() => false)) {
                await api('/auth/logout', { method: 'POST', session: false });
                await clearLogoutPending();
              }
              const result = await api<{ requiresTotp: boolean; challenge?: string }>('/auth/login', {
                method: 'POST', session: false, body: {
                  username: field(form, 'username'), password: field(form, 'password'), remember: form.has('remember'),
                },
              });
              if (result.requiresTotp && result.challenge) setChallenge(result.challenge);
              else await onLogin();
            }}>
              <label>Benutzername<input name="username" autoComplete="username" minLength={3} maxLength={64} required /></label>
              <PasswordField />
              <label className="checkbox"><input type="checkbox" name="remember" /> Angemeldet bleiben</label>
            </ActionForm>}
        {!setup && (challenge || mode === 'invite'
          ? <button className="text-button" onClick={() => { setChallenge(undefined); setMode('login'); }}><ArrowLeft size={16} /> Zur Anmeldung</button>
          : <button className="text-button" onClick={() => { setMode('invite'); setNotice(''); }}>Einladung annehmen <ArrowUpRight size={16} /></button>)}
      </div>
    </section>
  </main>;
}
