import { useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { api, errorMessage, timeLabel } from './api';
import { Notice } from './forms';

interface Entry {
  id: string; workspaceId: string; type: string; message: string; readAt: string | null; createdAt: string;
}
interface Inbox { items: Entry[]; unread: number }

export function Notifications({ onOpen }: { onOpen: (workspaceId: string, page: 'loans' | 'maintenance') => void }) {
  const [data, setData] = useState<Inbox>();
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');
  const lastNotice = useRef<string | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    function poll() {
      void api<Inbox>('/notifications', { signal: controller.signal }).then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        const current = result.items.find((item) => !item.readAt)?.id ?? '';
        if (current && lastNotice.current !== undefined && current !== lastNotice.current) window.stageDesktop?.notify(current);
        lastNotice.current = current;
      }).catch((issue: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(issue));
      });
    }
    poll();
    window.addEventListener('stage-notification', poll);
    const timer = setInterval(poll, 60000);
    return () => { controller.abort(); clearInterval(timer); window.removeEventListener('stage-notification', poll); };
  }, []);
  useEffect(() => {
    const listener = () => setVisible(true);
    const unbind = window.stageDesktop?.onNotificationClick(listener);
    window.addEventListener('stage-android-notification', listener);
    return () => { unbind?.(); window.removeEventListener('stage-android-notification', listener); };
  }, []);

  return <div className="notifications">
    <button className="icon-button" aria-label={data?.unread ? `Benachrichtigungen (${data.unread} ungelesen)` : 'Benachrichtigungen'}
      aria-expanded={visible} onClick={() => {
        setVisible(!visible);
        if (!visible) void api<Inbox>('/notifications').then(setData).catch((issue: unknown) => setError(errorMessage(issue)));
      }}>
      <Bell size={18} />
      {Boolean(data?.unread) && <span className="notification-badge">{data?.unread}</span>}
    </button>
    {visible && <section className="panel notification-panel" aria-label="Benachrichtigungen">
      <h2>Benachrichtigungen</h2>
      {error && <Notice error>{error}</Notice>}
      {data && data.items.length === 0 && <p className="muted">Keine Benachrichtigungen.</p>}
      <ul className="entry-list">{data?.items.map((entry) => <li key={entry.id}>
        <button className="item-link" onClick={() => {
          void api(`/notifications/${entry.id}/read`, { method: 'POST' }).then(async () => {
            setData(await api<Inbox>('/notifications'));
            setVisible(false);
            onOpen(entry.workspaceId, entry.type.startsWith('LOAN') ? 'loans' : 'maintenance');
          }).catch((issue: unknown) => setError(errorMessage(issue)));
        }}><span><strong>{entry.message}</strong><small>{timeLabel(entry.createdAt)}{entry.readAt ? '' : ' · Ungelesen'}</small></span></button>
      </li>)}</ul>
      <button className="text-button" onClick={() => setVisible(false)}>Schließen</button>
    </section>}
  </div>;
}
