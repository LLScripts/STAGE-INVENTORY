import { useState } from 'react';
import { FolderTree, ListPlus, NotebookTabs } from 'lucide-react';
import { customTypes } from '@stage/shared';
import type { Category, CustomField } from '@stage/shared';
import { api, errorMessage } from './api';
import { AssetEditor, CategoryOptions } from './asset-editor';
import type { Catalog, Template } from './asset-editor';
import { ActionForm, field, Notice } from './forms';

export function CatalogPage({ base, catalog, reload }: { base: string; catalog: Catalog; reload: () => Promise<void> }) {
  const [category, setCategory] = useState<Category>();
  const [customField, setField] = useState<CustomField>();
  const [template, setTemplate] = useState<Template>();
  const [templateName, setTemplateName] = useState('');
  const [error, setError] = useState('');

  function archive(path: string, version: string, confirmation: string) {
    if (!window.confirm(confirmation)) return;
    void api(path, { method: 'DELETE', version }).then(reload).catch((issue: unknown) => setError(errorMessage(issue)));
  }

  return <div className="page-stack">
    {error && <Notice error>{error}</Notice>}
    <div className="settings-grid">
      <section className="panel"><h2><FolderTree size={19} /> Kategorien</h2>
        <ActionForm key={category?.id ?? 'new'} compact label={category ? 'Kategorie speichern' : 'Kategorie anlegen'} onAction={async (form) => {
          await api(category ? `${base}/categories/${category.id}` : `${base}/categories`, {
            method: category ? 'PATCH' : 'POST', ...(category && { version: category.version }),
            body: { name: field(form, 'name'), prefix: field(form, 'prefix').toUpperCase(), parentId: field(form, 'parentId') || null },
          });
          setCategory(undefined);
          await reload();
        }}>
          <div className="field-pair">
            <label>Name<input name="name" required maxLength={100} defaultValue={category?.name} /></label>
            <label>Präfix<input name="prefix" required minLength={2} maxLength={8} pattern="[a-zA-Z][a-zA-Z0-9]{1,7}" defaultValue={category?.prefix} /></label>
          </div>
          <label>Übergeordnete Kategorie<select name="parentId" defaultValue={category?.parentId ?? ''}>
            <option value="">Keine</option><CategoryOptions categories={catalog.categories.filter((value) => value.id !== category?.id)} />
          </select></label>
        </ActionForm>
        {category && <button className="text-button" onClick={() => setCategory(undefined)}>Abbrechen</button>}
        <ul className="entry-list">{catalog.categories.map((value) => <li key={value.id}>
          <div><strong>{value.name}</strong><small>{value.prefix}{value.parentId ? ` · ${catalog.categories.find((parent) => parent.id === value.parentId)?.name ?? ''}` : ''}</small></div>
          <div className="button-row">
            <button className="button secondary" onClick={() => setCategory(value)}>Bearbeiten</button>
            <button className="button secondary" onClick={() => archive(`${base}/categories/${value.id}`, value.version, 'Kategorie archivieren?')}>Archivieren</button>
          </div>
        </li>)}</ul>
      </section>
      <section className="panel"><h2><ListPlus size={19} /> Eigene Datenfelder</h2>
        <ActionForm key={customField?.id ?? 'new'} compact label={customField ? 'Datenfeld speichern' : 'Datenfeld anlegen'} onAction={async (form) => {
          await api(customField ? `${base}/custom-fields/${customField.id}` : `${base}/custom-fields`, {
            method: customField ? 'PATCH' : 'POST', ...(customField && { version: customField.version }),
            body: {
              name: field(form, 'name'), type: field(form, 'type'), categoryId: field(form, 'categoryId') || null,
              options: field(form, 'options').split('\n').map((value) => value.trim()).filter(Boolean),
            },
          });
          setField(undefined);
          await reload();
        }}>
          <label>Name<input name="name" maxLength={100} required defaultValue={customField?.name} /></label>
          <label>Datentyp<select name="type" defaultValue={customField?.type ?? 'TEXT'}>
            {Object.entries(customTypes).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
          </select></label>
          <label>Kategorie<select name="categoryId" defaultValue={customField?.categoryId ?? ''}>
            <option value="">Alle Kategorien</option><CategoryOptions categories={catalog.categories} />
          </select></label>
          <label>Optionen für den Datentyp Auswahl<textarea name="options" rows={3} placeholder="Eine Option pro Zeile" defaultValue={customField?.options.join('\n')} /></label>
        </ActionForm>
        {customField && <button className="text-button" onClick={() => setField(undefined)}>Abbrechen</button>}
        <ul className="entry-list">{catalog.fields.map((value) => <li key={value.id}>
          <div><strong>{value.name}</strong><small>{customTypes[value.type]}</small></div>
          <div className="button-row">
            <button className="button secondary" onClick={() => setField(value)}>Bearbeiten</button>
            <button className="button secondary" onClick={() => archive(`${base}/custom-fields/${value.id}`, value.version, 'Datenfeld aus den Formularen ausblenden?')}>Ausblenden</button>
          </div>
        </li>)}</ul>
      </section>
    </div>
    <section className="panel"><h2><NotebookTabs size={19} /> Vorlagen</h2>
      <ul className="entry-list">{catalog.templates.map((value) => <li key={value.id}>
        <strong>{value.name}</strong><div className="button-row">
          <button className="button secondary" onClick={() => { setTemplate(value); setTemplateName(value.name); }}>Bearbeiten</button>
          <button className="button secondary" onClick={() => archive(`${base}/templates/${value.id}`, value.version, 'Vorlage entfernen?')}>Entfernen</button>
        </div>
      </li>)}</ul>
      <details className="editor-group" open={Boolean(template) || undefined}>
        <summary>{template ? 'Vorlage bearbeiten' : 'Neue Vorlage erstellen'}</summary>
        <label>Vorlagenname<input maxLength={100} value={templateName} onChange={(event) => setTemplateName(event.target.value)} /></label>
        <AssetEditor key={template?.id ?? 'new'} catalog={catalog} {...(template && { draft: template.payload })}
          label="Vorlage speichern" onSave={async (payload) => {
            await api(template ? `${base}/templates/${template.id}` : `${base}/templates`, {
              method: template ? 'PATCH' : 'POST', ...(template && { version: template.version }),
              body: { name: templateName, payload },
            });
            setTemplate(undefined);
            setTemplateName('');
            await reload();
          }} />
        {template && <button className="text-button" onClick={() => { setTemplate(undefined); setTemplateName(''); }}>Abbrechen</button>}
      </details>
    </section>
  </div>;
}
