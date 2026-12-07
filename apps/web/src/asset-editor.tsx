import { useState } from 'react';
import { assetDetails, assetTypes, availability, conditions, customTypes } from '@stage/shared';
import type { Asset, AssetInput, AssetType, Category, CustomField, CustomValue, DetailKey } from '@stage/shared';
import { ActionForm, field } from './forms';

export interface Template { id: string; name: string; payload: AssetInput; version: string }
export interface Person { id: string; displayName: string }
export interface Catalog { categories: Category[]; fields: CustomField[]; templates: Template[]; people: Person[] }

const nullable = (form: FormData, key: string) => field(form, key).trim() || null;
const summary = [
  ['manufacturer', 'Hersteller'], ['model', 'Modell'], ['serialNumber', 'Seriennummer'],
  ['productUrl', 'Produktlink'], ['purchaseDate', 'Kaufdatum'], ['purchasePrice', 'Kaufpreis'],
  ['currency', 'Währung'], ['weight', 'Gewicht (kg)'], ['powerW', 'Leistungsaufnahme (W)'],
] as const;
const decimalFields = new Set(['purchasePrice', 'weight', 'powerW']);

export function CategoryOptions({ categories }: { categories: Category[] }) {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const label = (category: Category) => {
    const labels = [category.name];
    let parent = category.parentId ? byId.get(category.parentId) : undefined;
    while (parent && labels.length < categories.length) {
      labels.unshift(parent.name);
      parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    }
    return labels.join(' / ');
  };
  return <>{categories.map((category) => <option key={category.id} value={category.id}>{label(category)}</option>)}</>;
}

function FieldValue({ definition, value }: { definition: CustomField; value?: CustomValue }) {
  const text = value === undefined || value === null ? '' : String(value);
  return <label>{definition.name}
    {definition.type === 'BOOLEAN' || definition.type === 'CHOICE'
      ? <select name={definition.id} defaultValue={text}><option value="">Keine Angabe</option>
        {(definition.type === 'BOOLEAN' ? [['true', 'Ja'], ['false', 'Nein']] : definition.options.map((option) => [option, option]))
          .map(([option, label]) => <option key={option} value={option}>{label}</option>)}
      </select>
      : <input name={definition.id} defaultValue={text} step="any"
        type={definition.type === 'NUMBER' ? 'number' : definition.type === 'DATE' ? 'date' : definition.type === 'URL' ? 'url' : 'text'}
        maxLength={4000} title={customTypes[definition.type]} />}
  </label>;
}

export function AssetEditor({ catalog, item, draft, label, onSave }: {
  catalog: Catalog; item?: Asset; draft?: AssetInput; label: string; onSave: (value: AssetInput) => Promise<void>;
}) {
  const initial = item ?? draft;
  const [type, setType] = useState<AssetType>(initial?.type ?? 'DEVICE');
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? '');
  const activeFields = catalog.fields.filter((value) => !value.categoryId || value.categoryId === categoryId);
  const detailFields = Object.entries(assetDetails).filter(([, value]) => !('only' in value) || value.only === type);
  const stockItem = type === 'QUANTITY' || type === 'CONSUMABLE';
  return <ActionForm label={label} onAction={async (form) => {
    const details = Object.fromEntries(detailFields.map(([key, definition]) => {
      const value = field(form, key).trim();
      return [key, definition.input === 'decimal' ? value.replace(',', '.') : value];
    }).filter(([, value]) => value));
    const customValues = Object.fromEntries(activeFields.flatMap((definition) => {
      const value = field(form, definition.id);
      if (value === '') return [];
      return [[definition.id, definition.type === 'BOOLEAN' ? value === 'true'
        : definition.type === 'NUMBER' ? Number(value) : value]];
    }));
    const status = field(form, 'status') as AssetInput['status'];
    const payload: AssetInput = {
      name: field(form, 'name'), type, categoryId: categoryId || null,
      description: nullable(form, 'description'), notes: nullable(form, 'notes'), ownerId: nullable(form, 'ownerId'),
      responsibleId: nullable(form, 'responsibleId'), tags: field(form, 'tags').split(',').map((tag) => tag.trim()).filter(Boolean),
      condition: field(form, 'condition') as NonNullable<AssetInput['condition']>, ...(status && { status }),
      ...(stockItem && { unit: nullable(form, 'unit') }),
      ...(stockItem && !item && { quantity: (field(form, 'quantity').trim() || '0').replace(',', '.') }),
      ...(type === 'CABLE' && { labelCopies: Number(field(form, 'labelCopies') || '1') }),
      ...Object.fromEntries(summary.map(([key]) => {
        const value = nullable(form, key);
        return [key, value !== null && decimalFields.has(key) ? value.replace(',', '.') : value];
      })),
      details, customValues,
    };
    await onSave(payload);
  }}>
    <div className="field-pair">
      <label>Bezeichnung<input autoFocus name="name" defaultValue={initial?.name} maxLength={100} required /></label>
      <label>Typ<select value={type} onChange={(event) => setType(event.target.value as AssetType)} disabled={Boolean(item)}>
        {Object.entries(assetTypes).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
      </select></label>
      <label>Kategorie<select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
        <option value="">Ohne Kategorie</option><CategoryOptions categories={catalog.categories} />
      </select></label>
      <label>Tags<input name="tags" defaultValue={initial?.tags?.join(', ')} maxLength={1640} placeholder="Durch Kommas getrennt" /></label>
      <label>Zustand<select name="condition" defaultValue={initial?.condition ?? 'UNKNOWN'}>
        {Object.entries(conditions).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
      </select></label>
      <label>Verfügbarkeit<select name="status" defaultValue={initial?.status ?? 'AVAILABLE'}>
        {Object.entries(availability).filter(([key]) => key !== 'ARCHIVED').map(([key, value]) => <option key={key} value={key}>{value}</option>)}
      </select></label>
      {stockItem && !item && <label>Anfangsbestand<input name="quantity" inputMode="decimal" defaultValue={initial?.quantity ?? '0'} maxLength={19} /></label>}
      {stockItem && <label>Einheit<input name="unit" placeholder="Stück, Meter, Rolle …" defaultValue={initial?.unit ?? ''} maxLength={32} /></label>}
      {type === 'CABLE' && <label>Kabeletiketten<select name="labelCopies" defaultValue={initial?.labelCopies ?? 1}>
        <option value="1">Ein Etikett</option><option value="2">Zwei identische Etiketten</option>
      </select></label>}
    </div>
    <details className="editor-group" open={type === 'CABLE' || undefined}>
      <summary>Technik, Kauf und Personen</summary>
      <div className="field-pair">
        {summary.map(([key, label]) => <label key={key}>{label}<input name={key} defaultValue={initial?.[key] ?? ''}
          type={key === 'purchaseDate' ? 'date' : key === 'productUrl' ? 'url' : 'text'}
          inputMode={decimalFields.has(key) ? 'decimal' : 'text'}
          maxLength={key === 'currency' ? 3 : key === 'productUrl' ? 2000 : 150} /></label>)}
        {detailFields.map(([key, definition]) => <label key={key}>{definition.label}<input name={key}
          defaultValue={initial?.details?.[key as DetailKey] ?? ''} maxLength={4000}
          type={definition.input === 'date' ? 'date' : 'text'} inputMode={definition.input === 'decimal' ? 'decimal' : 'text'} /></label>)}
        {[['ownerId', 'Eigentümer'], ['responsibleId', 'Verantwortliche Person']].map(([key, label]) => <label key={key}>{label}
          <select name={key} defaultValue={initial?.[key as 'ownerId' | 'responsibleId'] ?? ''}>
            <option value="">Keine Angabe</option>
            {catalog.people.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}
          </select></label>)}
      </div>
    </details>
    {activeFields.length > 0 && <details className="editor-group" open>
      <summary>Eigene Datenfelder</summary>
      <div className="field-pair">{activeFields.map((definition) => <FieldValue definition={definition} key={definition.id}
        {...(initial?.customValues?.[definition.id] !== undefined && { value: initial.customValues[definition.id] })} />)}</div>
    </details>}
    <details className="editor-group">
      <summary>Beschreibung und Notizen</summary>
      <label>Beschreibung<textarea name="description" rows={3} defaultValue={initial?.description ?? ''} maxLength={10000} /></label>
      <label>Notizen<textarea name="notes" rows={3} defaultValue={initial?.notes ?? ''} maxLength={10000} /></label>
    </details>
  </ActionForm>;
}
