import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Archive, Boxes, CalendarDays, ChevronDown, ClipboardCheck, ClipboardList, HelpCircle, LayoutDashboard, Layers3, LogOut, Menu, ScanLine, Tags, UserRound, Users, Wrench } from 'lucide-react';
import type { Asset, UiPreferences } from '@stage/shared';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/800.css';
import '@fontsource/jetbrains-mono/400.css';
import { AccessPage, Brand } from './access-page';
import { useAndroidNotifications } from './android-notifications';
import { AccountPage } from './account-page';
import { BackupPage } from './backup-page';
import { api, errorMessage, RequestError } from './api';
import type { Account, Workspace } from './api';
import { CountPage } from './count-page';
import { DashboardPage } from './dashboard';
import type { BrandStyle } from './dashboard';
import { ActionForm, field, Notice } from './forms';
import { HelpPage } from './help-page';
import { InventoryPage } from './inventory-page';
import { LabelPage } from './label-page';
import { MaintenancePage } from './maintenance-page';
import { Notifications } from './notifications';
import { useUpdateCheck } from './release-settings';
import { activateOffline, cachedRead, clearLogoutPending, clearOffline, logoutPending, offlineAccount, outbox, suspendOffline } from './offline';
import { SchedulePage } from './schedule-page';
import { ScannerPage } from './scanner-page';
import { SearchBox } from './search';
import type { SearchHit } from './search';
import { SyncPanel } from './sync-panel';
import { UsersPage } from './users-page';
import { WorkspacePage } from './workspace-page';
import './style.css';

type Page = 'dashboard' | 'inventory' | 'counts' | 'loans' | 'events' | 'maintenance' | 'scan' | 'labels' | 'account' | 'workspaces' | 'users' | 'backup' | 'help';
interface Setup { configured: boolean; available: boolean }

function App() {
  const [setup, setSetup] = useState<Setup>();
  const [account, setAccount] = useState<Account>();
  const [workspaceId, selectWorkspace] = useState('');
  const [page, setPage] = useState<Page>(sessionStorage.getItem('stage-page') === 'inventory' ? 'inventory' : 'dashboard');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [preferences, setPreferences] = useState<UiPreferences>({});
  const [handoff, setHandoff] = useState<{ workspaceId: string; item: Asset }>();
  const [searchHit, setSearchHit] = useState<SearchHit>();
  const [branding, setBranding] = useState<{ workspaceId: string; style: BrandStyle }>();
  const [more, setMore] = useState(false);
  const workspace = account?.workspaces.find((candidate) => candidate.id === workspaceId) ?? account?.workspaces[0];
  const activeWorkspace = workspace?.id;
  useAndroidNotifications(account?.id);
  const newVersion = useUpdateCheck(account?.id);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    setError('');
    async function start() {
      if (await logoutPending().catch(() => false)) {
        await api('/auth/logout', { method: 'POST', session: false, ...options });
        await clearLogoutPending();
      }
      const result = await api<Setup>('/setup', { session: false, ...options });
      if (result.configured) {
        try {
          const user = await api<Account>('/me', options);
          if (!controller.signal.aborted) await activateOffline(user).catch(() => undefined);
          if (!controller.signal.aborted) setAccount(user);
        } catch (issue) {
          if (!(issue instanceof RequestError) || issue.status !== 401) throw issue;
          if (!controller.signal.aborted) await suspendOffline().catch(() => undefined);
        }
      }
      if (!controller.signal.aborted) setSetup(result);
    }
    void start().catch(async (issue: unknown) => {
      if (controller.signal.aborted) return;
      const local = issue instanceof TypeError ? await offlineAccount().catch(() => undefined) : undefined;
      if (local && !controller.signal.aborted) {
        setAccount(local);
        setSetup({ configured: true, available: false });
      } else if (!controller.signal.aborted) setError(errorMessage(issue));
    });
    return () => controller.abort();
  }, [retry]);

  useEffect(() => {
    if (!account?.id) return;
    const controller = new AbortController();
    void api<UiPreferences>('/me/preferences', { signal: controller.signal }).then(setPreferences).catch((issue: unknown) => {
      if (!controller.signal.aborted && !(issue instanceof TypeError)) setError(errorMessage(issue));
    });
    return () => controller.abort();
  }, [account?.id]);

  useEffect(() => {
    document.documentElement.dataset.theme = preferences.theme ?? 'system';
    document.documentElement.dataset.density = preferences.density ?? 'normal';
  }, [preferences]);
  useEffect(() => { sessionStorage.setItem('stage-page', page); }, [page]);
  useEffect(() => {
    if (!activeWorkspace) return;
    const controller = new AbortController();
    void cachedRead<BrandStyle>(activeWorkspace, `/workspaces/${activeWorkspace}/branding`, controller.signal)
      .then((style) => { if (!controller.signal.aborted) setBranding({ workspaceId: activeWorkspace, style }); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [activeWorkspace]);
  useEffect(() => {
    if (!account) return;
    function scanShortcut(event: KeyboardEvent) {
      if (event.key !== 'F4' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey
        || event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      setPage('scan');
    }
    window.addEventListener('keydown', scanShortcut);
    return () => window.removeEventListener('keydown', scanShortcut);
  }, [account]);
  useEffect(() => {
    if (!account) return;
    const query = new URLSearchParams(location.search);
    const workspaceId = query.get('workspace');
    const assetId = query.get('asset');
    if (!workspaceId || !assetId || !account.workspaces.some((item) => item.id === workspaceId)) return;
    const controller = new AbortController();
    void api<Asset>(`/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(assetId)}`, { signal: controller.signal }).then((item) => {
      if (controller.signal.aborted) return;
      selectWorkspace(workspaceId);
      setHandoff({ workspaceId, item });
      setPage('inventory');
      history.replaceState(null, '', '/');
    }).catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [account]);

  const reload = async () => {
    const user = await api<Account>('/me');
    await activateOffline(user).catch(() => undefined);
    setAccount(user);
  };
  const signedOut = () => {
    setAccount(undefined); selectWorkspace(''); setPreferences({}); setHandoff(undefined); setSearchHit(undefined); setPage('dashboard');
  };
  useEffect(() => {
    if (!account?.id) return;
    function reconnect() {
      void api<Account>('/me').then(async (user) => {
        await activateOffline(user).catch(() => undefined);
        setAccount(user);
        setError('');
      }).catch((issue: unknown) => {
        if (issue instanceof RequestError && issue.status === 401) {
          void suspendOffline().catch(() => undefined);
          signedOut();
        }
      });
    }
    window.addEventListener('online', reconnect);
    return () => window.removeEventListener('online', reconnect);
  }, [account?.id]);
  if (!setup) return <main className="waiting">
    <Brand />
    {error ? <><Notice error>{error}</Notice><button className="button primary" onClick={() => setRetry(retry + 1)}>Erneut versuchen</button></>
      : <p role="status">Inventar wird geladen …</p>}
  </main>;

  if (!account) return <AccessPage setup={!setup.configured} available={setup.available} onLogin={reload}
    onSetup={() => setSetup({ configured: true, available: false })} />;

  const navigation = [
    { id: 'dashboard' as const, label: 'Dashboard', icon: LayoutDashboard },
    { id: 'inventory' as const, label: 'Inventar', icon: Boxes },
    { id: 'counts' as const, label: 'Inventuren', icon: ClipboardCheck },
    { id: 'loans' as const, label: 'Ausleihen', icon: ClipboardList },
    { id: 'events' as const, label: 'Veranstaltungen', icon: CalendarDays },
    { id: 'maintenance' as const, label: 'Wartung', icon: Wrench },
    { id: 'scan' as const, label: 'Scanner', icon: ScanLine },
    { id: 'labels' as const, label: 'Label Studio', icon: Tags },
    { id: 'workspaces' as const, label: 'Bereiche', icon: Layers3 },
    { id: 'account' as const, label: 'Mein Konto', icon: UserRound },
    ...(account.isSystemAdmin ? [{ id: 'users' as const, label: 'Benutzer', icon: Users }, { id: 'backup' as const, label: 'Sicherungen', icon: Archive }] : []),
    { id: 'help' as const, label: 'Hilfe', icon: HelpCircle },
  ];
  const brand = branding?.workspaceId === workspace?.id ? branding?.style : undefined;
  const go = (next: Page) => { setPage(next); setError(''); setHandoff(undefined); setSearchHit(undefined); setMore(false); };
  const showAsset = (item: Asset) => {
    if (!workspace) return;
    setHandoff({ workspaceId: workspace.id, item }); setPage('inventory');
  };

  return <div className="app-shell">
    <aside className="sidebar">
      <Brand name={brand?.brandName ?? null} logo={brand?.brandLogo ?? null} />
      <nav aria-label="Hauptnavigation" data-more={more}>{navigation.map(({ id, label, icon: Icon }) =>
        <button key={id} onClick={() => go(id)} aria-current={page === id ? 'page' : undefined}>
          <Icon size={19} aria-hidden="true" />{label}
        </button>)}</nav>
      <button className="logout" onClick={() => {
        void (async () => {
          const pending = await outbox(account.id).catch(() => []);
          if (pending.length && !window.confirm(`Beim Abmelden werden ${pending.length} lokale Vorgänge verworfen. Jetzt abmelden?`)) return;
          let deferred = false;
          try {
            await api('/auth/logout', { method: 'POST', session: false });
          } catch (issue) {
            if (!(issue instanceof TypeError)) throw issue;
            deferred = true;
          }
          await clearOffline(account.id, deferred);
          signedOut();
        })().catch((issue: unknown) => setError(errorMessage(issue)));
      }}><LogOut size={18} /> Abmelden</button>
    </aside>
    <nav className="mobile-nav" aria-label="Schnellzugriff">
      {([
        ['dashboard', 'Start', LayoutDashboard], ['inventory', 'Inventar', Boxes], ['scan', 'Scan', ScanLine], ['counts', 'Aktivität', ClipboardCheck],
      ] as const).map(([id, label, Icon]) => <button key={id} aria-current={page === id ? 'page' : undefined} onClick={() => go(id)}>
        <Icon size={20} />{label}
      </button>)}
      <button aria-expanded={more} onClick={() => setMore(!more)}><Menu size={20} />Mehr</button>
    </nav>
    <div className="app-body">
      <header className="topbar">
        <div className="area-control">
          <Layers3 size={17} aria-hidden="true" />
          <select aria-label="Aktiver Bereich" value={workspace?.id ?? ''} disabled={!workspace}
            onChange={(event) => selectWorkspace(event.target.value)}>
            {!workspace && <option value="">Kein Bereich</option>}
            {account.workspaces.map((choice) => <option value={choice.id} key={choice.id}>
              {choice.name} · {choice.kind === 'SHARED' ? 'Gemeinsam' : 'Privat'}
            </option>)}
          </select>
          <ChevronDown size={15} aria-hidden="true" />
        </div>
        <div className="top-actions">
          <SearchBox areas={account.workspaces} onSelect={async (hit) => {
            setHandoff(undefined);
            setSearchHit(hit);
            selectWorkspace(hit.workspaceId);
            if (hit.type === 'asset') setHandoff({ workspaceId: hit.workspaceId, item: await api<Asset>(`/workspaces/${hit.workspaceId}/assets/${hit.id}`) });
            setPage(hit.type === 'loan' ? 'loans' : hit.type === 'event' ? 'events' : 'inventory');
          }} />
          {workspace && <SyncPanel key={`${account.id}:${workspace.id}`} userId={account.id} workspaceId={workspace.id} />}
          <Notifications key={account.id} onOpen={(id, page) => { selectWorkspace(id); setPage(page); }} />
          <button className="top-profile" onClick={() => setPage('account')}>
            <span className="avatar">{account.displayName.slice(0, 2).toLocaleUpperCase('de-DE')}</span>
            <span>{account.displayName}</span>
          </button>
        </div>
      </header>
      <main className="app-content">
        {error && <Notice error>{error}</Notice>}
        {newVersion && <Notice>App-Update {newVersion} verfügbar. <button className="text-button" onClick={() => go('account')}>App-Updates öffnen</button></Notice>}
        {page === 'dashboard' && (workspace ? <DashboardPage workspace={workspace} preferences={preferences}
          onPreferences={setPreferences} onNavigate={go} onAsset={showAsset} />
          : <Notice>Lege unter „Bereiche“ einen Inventarbereich an.</Notice>)}
        {page === 'help' && <HelpPage />}
        {page === 'inventory' && (workspace ? <InventoryPage key={`${workspace.id}:${handoff?.item.id ?? searchHit?.id ?? ''}`} workspace={workspace}
          preferences={preferences} onPreferences={setPreferences}
          onLabel={(item) => { setHandoff({ workspaceId: workspace.id, item }); setPage('labels'); }}
          {...(searchHit?.workspaceId === workspace.id && searchHit.type === 'location' && { initialLocation: searchHit.id })}
          {...(handoff?.workspaceId === workspace.id && { initialItem: handoff.item })} />
          : <Notice>Lege unter „Bereiche“ einen Inventarbereich an.</Notice>)}
        {page === 'counts' && (workspace ? <CountPage key={workspace.id} workspace={workspace} />
          : <Notice>Lege unter „Bereiche“ einen Inventarbereich an.</Notice>)}
        {(page === 'loans' || page === 'events') && (workspace
          ? <SchedulePage key={`${workspace.id}:${page}:${searchHit?.id ?? ''}`} workspace={workspace} initial={page}
            {...(searchHit?.workspaceId === workspace.id && ['loan', 'event'].includes(searchHit.type) && { initialBooking: searchHit.id })}
            {...(page === 'loans' && handoff?.workspaceId === workspace.id && { initialAsset: handoff.item })} />
          : <Notice>Lege unter „Bereiche“ einen Inventarbereich an.</Notice>)}
        {page === 'maintenance' && (workspace ? <MaintenancePage key={workspace.id} workspace={workspace} />
          : <Notice>Lege unter „Bereiche“ einen Inventarbereich an.</Notice>)}
        {page === 'scan' && (workspace ? <ScannerPage key={workspace.id} workspace={workspace}
          onAsset={(item) => { setHandoff({ workspaceId: workspace.id, item }); setPage('inventory'); }}
          onLoan={(item) => { setHandoff({ workspaceId: workspace.id, item }); setPage('loans'); }} />
          : <Notice>Lege unter „Bereiche“ einen Inventarbereich an.</Notice>)}
        {page === 'labels' && (workspace ? <LabelPage key={workspace.id} workspace={workspace}
          {...(handoff?.workspaceId === workspace.id && { initial: handoff.item })} />
          : <Notice>Lege unter „Bereiche“ einen Inventarbereich an.</Notice>)}
        {page === 'account' && <AccountPage account={account} reload={reload} onSignedOut={() => {
          void suspendOffline().catch(() => undefined);
          signedOut();
        }} onPreferences={setPreferences} {...(workspace && { workspace })} />}
        {page === 'users' && account.isSystemAdmin && <UsersPage />}
        {page === 'backup' && account.isSystemAdmin && <BackupPage totp={account.totpEnabled} />}
        {page === 'workspaces' && (workspace ? <WorkspacePage key={workspace.id} workspace={workspace} account={account}
          reload={reload} onSelect={selectWorkspace} onBrand={(style) => setBranding({ workspaceId: workspace.id, style })} /> : <section className="panel">
          <h1>Bereich anlegen</h1>
          <ActionForm compact label="Bereich anlegen" onAction={async (form) => {
            const created = await api<Workspace>('/workspaces', { method: 'POST', body: { name: field(form, 'name'), kind: field(form, 'kind') } });
            await reload();
            selectWorkspace(created.id);
          }}>
            <label>Name<input name="name" required maxLength={100} /></label>
            <label>Art<select name="kind"><option value="SHARED">Gemeinsam</option><option value="PRIVATE">Privat</option></select></label>
          </ActionForm>
        </section>)}
      </main>
    </div>
  </div>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Das App-Element fehlt.');
const publicToken = /^\/p\/([A-Za-z0-9_-]{43})$/.exec(location.pathname)?.[1];
createRoot(root).render(<StrictMode>{publicToken ? <PublicAsset token={publicToken} /> : <App />}</StrictMode>);
if (import.meta.env.PROD && !publicToken && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}

function PublicAsset({ token }: { token: string }) {
  const [values, setValues] = useState<Record<string, string | null>>();
  const [error, setError] = useState('');
  const labels: Record<string, string> = { manufacturer: 'Hersteller', model: 'Modell', description: 'Beschreibung', type: 'Typ' };
  useEffect(() => {
    const controller = new AbortController();
    void api<{ fields: Record<string, string | null> }>(`/public/${token}`, { session: false, signal: controller.signal })
      .then(({ fields }) => setValues(fields)).catch((issue: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(issue));
      });
    return () => controller.abort();
  }, [token]);
  return <main className="waiting">
    <Brand />
    {error ? <Notice error>{error}</Notice> : values ? <section className="panel">
      <h1>{values.name ?? 'Gegenstand'}</h1>
      <dl className="asset-facts">{Object.entries(values).filter(([key, value]) => key !== 'name' && value).map(([key, value]) =>
        <div key={key}><dt>{labels[key]}</dt><dd>{value}</dd></div>)}</dl>
    </section> : <p role="status">Freigabe wird geladen …</p>}
  </main>;
}
