import { useEffect, useState } from 'react';
import { Activity, Archive, Boxes, ChartNoAxesColumn, Clock3, Coins, Heart, ListChecks, Wrench } from 'lucide-react';
import type { Asset, DashboardWidget, UiPreferences } from '@stage/shared';
import { api, errorMessage, timeLabel } from './api';
import type { Workspace } from './api';
import { ActionForm, field, Notice } from './forms';
import { cachedRead } from './offline';

interface CardAsset { id: string; name: string; inventoryNumber: string }
interface Dashboard {
  inventory: number; loans: number; late: number; defects: number; maintenance: number; priceCounts: number;
  values: { currency: string; value: string }[];
  categories: { id: string | null; name: string; count: number }[];
  favorites: CardAsset[]; recent: CardAsset[];
  activity: { id: string; action: string; createdAt: string }[];
}

const cards: Record<DashboardWidget, string> = {
  inventory: 'Gegenstände', value: 'Anschaffungswert', loans: 'Offene Ausleihen', defects: 'Offene Defekte', maintenance: 'Fällige Wartung',
  categories: 'Kategorien', favorites: 'Favoriten', recent: 'Zuletzt verwendet', activity: 'Aktivitäten',
};
const auditLabels: Record<string, string> = {
  'asset.created': 'Gegenstand erfasst', 'asset.updated': 'Gegenstand bearbeitet', 'asset.moved': 'Gegenstand umgelagert',
  'asset.duplicated': 'Gegenstand dupliziert', 'asset.archive': 'Gegenstand archiviert', 'asset.restore': 'Gegenstand wiederhergestellt',
  'asset.trash': 'Gegenstand in den Papierkorb verschoben', 'asset.csv_imported': 'CSV-Import', 'asset.bulk_created': 'Massenerfassung',
  'asset.stock_changed': 'Bestand gebucht', 'asset.cable_tested': 'Kabelprüfung erfasst', 'asset.exported': 'Inventar exportiert',
  'booking.created': 'Buchung angelegt', 'booking.updated': 'Buchung bearbeitet', 'booking.cancelled': 'Buchung storniert',
  'inventory.started': 'Inventur begonnen', 'inventory.closed': 'Inventur abgeschlossen',
  'repair.opened': 'Defekt gemeldet', 'repair.resolved': 'Reparatur abgeschlossen',
  'maintenance.created': 'Wartungsplan angelegt', 'maintenance.recorded': 'Wartung erfasst',
};

export interface BrandStyle { brandName: string | null; brandLogo: string | null; version: string }

export function BrandingEditor({ workspace, onSave }: { workspace: Workspace; onSave: (brand: BrandStyle) => void }) {
  const [brand, setBrand] = useState<BrandStyle>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const root = `/workspaces/${workspace.id}/branding`;
  useEffect(() => {
    const controller = new AbortController();
    void api<BrandStyle>(root, { signal: controller.signal }).then(setBrand)
      .catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [root]);
  return <section className="panel"><h2>Logo und Branding</h2>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    {brand && <ActionForm compact key={brand.version} label="Branding speichern" onAction={async (form) => {
      const file = form.get('logo');
      let logo = form.has('remove') ? null : brand.brandLogo;
      if (file instanceof File && file.size) {
        if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 250 * 1024) {
          setError('Wähle ein PNG- oder JPEG-Logo bis 250 KB.');
          return;
        }
        logo = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
      }
      const updated = await api<BrandStyle>(root, { method: 'PUT', version: brand.version,
        body: { name: field(form, 'name').trim() || null, logo } });
      setBrand(updated); onSave(updated); setError(''); setNotice('Branding gespeichert.');
    }}>
      <label>Anzeigename<input name="name" defaultValue={brand.brandName ?? ''} maxLength={100} placeholder="STAGE INVENTORY" /></label>
      <label>Logo<input name="logo" type="file" accept="image/png,image/jpeg" /></label>
      {brand.brandLogo && <label className="checkbox"><input type="checkbox" name="remove" /> Standardlogo verwenden</label>}
    </ActionForm>}
  </section>;
}

export function DashboardPage({ workspace, preferences, onPreferences, onNavigate, onAsset }: {
  workspace: Workspace; preferences: UiPreferences; onPreferences: (preferences: UiPreferences) => void;
  onNavigate: (page: 'inventory' | 'loans' | 'maintenance') => void; onAsset: (asset: Asset) => void;
}) {
  const [data, setData] = useState<Dashboard>();
  const [error, setError] = useState('');
  const [settings, setSettings] = useState(false);
  const scope = `/workspaces/${workspace.id}`;
  const widgets = preferences.dashboard ?? Object.keys(cards) as DashboardWidget[];
  const enabled = (key: DashboardWidget) => widgets.includes(key);
  useEffect(() => {
    const controller = new AbortController();
    void cachedRead<Dashboard>(workspace.id, `${scope}/dashboard`, controller.signal).then(setData)
      .catch((issue: unknown) => { if (!controller.signal.aborted) setError(errorMessage(issue)); });
    return () => controller.abort();
  }, [workspace.id, scope]);

  function open(asset: CardAsset) {
    void cachedRead<Asset>(workspace.id, `${scope}/assets/${asset.id}`).then(onAsset)
      .catch((issue: unknown) => setError(errorMessage(issue)));
  }

  return <div className="page-stack">
    <div className="page-toolbar">
      <div className="page-heading"><h1>Dashboard</h1><p>{workspace.name}</p></div>
      <button className="button secondary" onClick={() => setSettings(!settings)}>{settings ? 'Einstellungen schließen' : 'Dashboard anpassen'}</button>
    </div>
    {error && <Notice error>{error}</Notice>}
    {settings && <section className="panel"><h2>Bereiche im Dashboard</h2>
      <ActionForm compact label="Dashboard speichern" onAction={async (form) => {
        const updated = await api<UiPreferences>('/me/preferences', { method: 'PATCH', body: { dashboard: form.getAll('widget') } });
        onPreferences(updated);
        setSettings(false);
      }}>
        <div className="check-list">{Object.entries(cards).map(([key, title]) => <label key={key} className="checkbox">
          <input type="checkbox" name="widget" value={key} defaultChecked={widgets.includes(key as DashboardWidget)} />{title}
        </label>)}</div>
      </ActionForm>
    </section>}
    {!data && !error && <p role="status">Dashboard wird geladen …</p>}
    {data && <>
      <div className="metric-grid">
        {enabled('inventory') && <button className="panel metric" onClick={() => onNavigate('inventory')}><Boxes size={20} /><span>Gegenstände</span>
          <strong>{data.inventory.toLocaleString('de-DE')}</strong></button>}
        {enabled('value') && <section className="panel metric"><Coins size={20} /><span>Anschaffungswert</span>
          {data.values.length ? data.values.map((entry) => <strong key={entry.currency}>
            {new Intl.NumberFormat('de-DE', { style: 'currency', currency: entry.currency }).format(entry.value as unknown as number)}
          </strong>) : <strong>–</strong>}
          <small>{data.inventory - data.priceCounts} ohne Preisangabe</small>
        </section>}
        {enabled('loans') && <button className="panel metric" onClick={() => onNavigate('loans')}><Archive size={20} /><span>Offene Ausleihen</span>
          <strong>{data.loans}</strong><small>{data.late} überfällig</small></button>}
        {enabled('defects') && <button className="panel metric" onClick={() => onNavigate('maintenance')}><Wrench size={20} /><span>Offene Defekte</span>
          <strong>{data.defects}</strong></button>}
        {enabled('maintenance') && <button className="panel metric" onClick={() => onNavigate('maintenance')}><ListChecks size={20} /><span>Wartung</span>
          <strong>{data.maintenance}</strong><small>Fällig bis in 30 Tagen</small></button>}
      </div>
      <div className="settings-grid">
        {enabled('categories') && <section className="panel"><h2><ChartNoAxesColumn size={18} /> Kategorien</h2>
          {data.categories.length === 0 && <p className="muted">Das Inventar ist leer.</p>}
          <ul className="category-chart">
            {data.categories.map((row) => <li key={row.id ?? 'none'}>
              <div><strong>{row.name}</strong><span>{row.count}</span></div>
              <meter min={0} max={Math.max(1, data.inventory)} value={row.count} aria-label={`${row.name}, ${row.count} Gegenstände`} />
            </li>)}
          </ul>
        </section>}
        {(['favorites', 'recent'] as const).filter(enabled).map((collection) => <section key={collection} className="panel">
          <h2>{collection === 'favorites' ? <Heart size={18} /> : <Clock3 size={18} />}{cards[collection]}</h2>
          {!data[collection].length && <p className="muted">{collection === 'favorites' ? 'Noch keine Favoriten.' : 'Noch keine Gegenstände geöffnet.'}</p>}
          <ul className="entry-list">{data[collection].map((asset) => <li key={asset.id}>
            <button className="item-link" onClick={() => open(asset)}><span><strong>{asset.name}</strong><small>{asset.inventoryNumber}</small></span></button>
          </li>)}</ul>
        </section>)}
        {enabled('activity') && <section className="panel"><h2><Activity size={18} /> Aktivitäten</h2>
          {!data.activity.length && <p className="muted">Noch keine Aktivitäten.</p>}
          <ul className="entry-list">{data.activity.map((entry) => <li key={entry.id}>
            <span>{auditLabels[entry.action] ?? 'Eintrag geändert'}</span><time>{timeLabel(entry.createdAt)}</time>
          </li>)}</ul>
        </section>}
      </div>
    </>}
  </div>;
}
