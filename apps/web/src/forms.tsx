import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { AlertCircle, LoaderCircle } from 'lucide-react';
import { errorMessage } from './api';

export const field = (form: FormData, name: string) => String(form.get(name) ?? '');

export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <p className={error ? 'notice error' : 'notice'} role={error ? 'alert' : 'status'}>
    {error && <AlertCircle size={16} aria-hidden="true" />}<span>{children}</span>
  </p>;
}

export function ActionForm({ children, label, onAction, compact = false }: {
  children: ReactNode;
  label: string;
  onAction: (data: FormData) => Promise<void>;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await onAction(values);
    } catch (issue) {
      setError(errorMessage(issue));
    } finally {
      setBusy(false);
    }
  }
  return <form className={compact ? 'action-form compact-form' : 'action-form'} onSubmit={(event) => void submit(event)}>
    <fieldset disabled={busy}>{children}</fieldset>
    {error && <Notice error>{error}</Notice>}
    <button className="button primary" disabled={busy} type="submit">
      {busy && <LoaderCircle aria-hidden="true" size={16} className="spin" />}{label}
    </button>
  </form>;
}

export function PasswordField({ name = 'password', label = 'Passwort', newPassword = false, required = true }: {
  name?: string; label?: string; newPassword?: boolean; required?: boolean;
}) {
  return <label>{label}<input type="password" name={name} required={required}
    autoComplete={newPassword ? 'new-password' : 'current-password'} minLength={newPassword ? 12 : 1} maxLength={128} /></label>;
}

export function CodeField({ label = 'Bestätigungscode', required = true }: { label?: string; required?: boolean }) {
  return <label>{label}<input name="code" autoComplete="one-time-code" minLength={6} maxLength={32} required={required} /></label>;
}
