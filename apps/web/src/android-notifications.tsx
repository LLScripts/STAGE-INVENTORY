import { useEffect, useState } from 'react';
import { api } from './api';
import { Notice } from './forms';

const key = (userId: string) => `stage-android-push:${userId}`;
const push = () => window.Capacitor?.Plugins.PushNotifications;

export function useAndroidNotifications(userId?: string) {
  useEffect(() => {
    const plugin = push();
    const device = window.Capacitor?.Plugins.StageDevice;
    if (!plugin || !device || !userId) return;
    let active = true;
    const listeners: { remove(): Promise<void> }[] = [];
    async function start() {
      if (!plugin || !device || !userId || !(await device.capabilities()).push || !active) return;
      const manage = async (event: string, callback: (entry: { value?: string }) => void) => {
        const listener = await plugin.addListener(event, callback);
        if (active) listeners.push(listener);
        else await listener.remove();
      };
      await Promise.all([
        manage('registration', ({ value }) => {
          if (!active || !value || localStorage.getItem(key(userId)) === null) return;
          void api<{ id: string }>('/push/tokens', { method: 'POST', body: { token: value } }).then(({ id }) => {
            if (active && localStorage.getItem(key(userId)) !== null) localStorage.setItem(key(userId), id);
          }).catch(() => window.dispatchEvent(new Event('stage-android-push-error')));
        }),
        manage('registrationError', () => window.dispatchEvent(new Event('stage-android-push-error'))),
        manage('pushNotificationReceived', () => window.dispatchEvent(new Event('stage-notification'))),
        manage('pushNotificationActionPerformed', () => {
          window.dispatchEvent(new Event('stage-notification'));
          window.dispatchEvent(new Event('stage-android-notification'));
        }),
      ]);
      if (active && localStorage.getItem(key(userId)) !== null) await plugin.register();
    }
    void start().catch(() => window.dispatchEvent(new Event('stage-android-push-error')));
    return () => { active = false; for (const listener of listeners) void listener.remove(); };
  }, [userId]);
}

export function AndroidSettings({ userId }: { userId: string }) {
  const [available, setAvailable] = useState(false);
  const [enabled, setEnabled] = useState(localStorage.getItem(key(userId)) !== null);
  const [error, setError] = useState('');
  const device = window.Capacitor?.Plugins.StageDevice;
  useEffect(() => {
    if (!device) return;
    const listener = () => setError('Push konnte für dieses Gerät nicht registriert werden.');
    window.addEventListener('stage-android-push-error', listener);
    void device.capabilities().then((result) => setAvailable(result.push)).catch(listener);
    return () => window.removeEventListener('stage-android-push-error', listener);
  }, [device]);

  if (!device) return null;
  async function toggle() {
    const plugin = push();
    if (!plugin) return;
    setError('');
    if (enabled) {
      const id = localStorage.getItem(key(userId));
      if (id) await api(`/push/tokens/${id}`, { method: 'DELETE' });
      localStorage.removeItem(key(userId));
      await plugin.unregister();
      setEnabled(false);
      return;
    }
    if ((await plugin.requestPermissions()).receive !== 'granted') throw new Error('Die Benachrichtigungsberechtigung wurde nicht erteilt.');
    localStorage.setItem(key(userId), '');
    try { await plugin.register(); setEnabled(true); }
    catch (issue) { localStorage.removeItem(key(userId)); throw issue; }
  }

  return <section className="panel"><h2>Android-Gerät</h2>
    {error && <Notice error>{error}</Notice>}
    <div className="button-row">
      <button className="button secondary" onClick={() => void device.settings().catch(() => setError('Geräteeinstellungen konnten nicht geöffnet werden.'))}>Server und Gerätesperre</button>
      {available && <button className="button secondary" onClick={() => void toggle().catch((issue: unknown) =>
        setError(issue instanceof Error ? issue.message : 'Push-Einstellungen konnten nicht gespeichert werden.'))}>
        {enabled ? 'Push deaktivieren' : 'Push aktivieren'}
      </button>}
    </div>
  </section>;
}
