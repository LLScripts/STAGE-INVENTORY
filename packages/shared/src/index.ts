export { brotherMedia, labelFields } from './label.js';
export type { BrotherMedia, LabelField, LabelLayout, LabelNode, LabelNodeKind, LabelTemplate } from './label.js';

export const assetTypes = {
  DEVICE: { label: 'Gerät', prefix: 'DEV' },
  CABLE: { label: 'Kabel', prefix: 'CBL' },
  RACK: { label: 'Rack', prefix: 'RCK' },
  CASE: { label: 'Case', prefix: 'CAS' },
  QUANTITY: { label: 'Mengenartikel', prefix: 'DEV' },
  CONSUMABLE: { label: 'Verbrauchsmaterial', prefix: 'CON' },
  SET: { label: 'Set', prefix: 'SET' },
  OTHER: { label: 'Sonstiges', prefix: 'DEV' },
} as const;

export const initialCategories = [
  ['Audio', 'AUD'], ['Licht', 'LGT'], ['Kabel', 'CBL'], ['Geräte', 'DEV'], ['Racks', 'RCK'], ['Cases', 'CAS'],
  ['Netzwerk', 'NET'], ['IT', 'IT'], ['Werkzeug', 'TLS'], ['Zubehör', 'ACC'], ['Verbrauch', 'CON'],
  ['Standortausstattung', 'LOC'], ['Sets', 'SET'],
] as const;

export const conditions = {
  NEW: 'Neu', VERY_GOOD: 'Sehr gut', GOOD: 'Gut', USED: 'Gebraucht', DAMAGED: 'Beschädigt', BROKEN: 'Defekt', UNKNOWN: 'Unbekannt',
} as const;

export const availability = {
  AVAILABLE: 'Verfügbar', IN_USE: 'Im Einsatz', RESERVED: 'Reserviert', LOANED: 'Ausgeliehen',
  IN_REPAIR: 'In Reparatur', MISSING: 'Vermisst', ARCHIVED: 'Archiviert',
} as const;

export const customTypes = {
  TEXT: 'Text', NUMBER: 'Zahl', DATE: 'Datum', BOOLEAN: 'Ja/Nein', CHOICE: 'Auswahl', URL: 'URL',
} as const;

export const assetDetails = {
  warrantyUntil: { label: 'Garantieablauf', input: 'date' },
  dealer: { label: 'Händler', input: 'text' },
  dimensions: { label: 'Abmessungen', input: 'text' },
  connections: { label: 'Anschlüsse', input: 'text' },
  ipAddress: { label: 'IP-Adresse', input: 'text' },
  macAddress: { label: 'MAC-Adresse', input: 'text' },
  cableLength: { label: 'Kabellänge (m)', input: 'decimal', only: 'CABLE' },
  connectorA: { label: 'Stecker A', input: 'text', only: 'CABLE' },
  connectorB: { label: 'Stecker B', input: 'text', only: 'CABLE' },
  cableColor: { label: 'Kabelfarbe', input: 'text', only: 'CABLE' },
  cableType: { label: 'Kabeltyp', input: 'text', only: 'CABLE' },
  dguvV3: { label: 'DGUV-V3-Prüfung', input: 'date' },
  defectDescription: { label: 'Defektbeschreibung', input: 'text' },
  voltage: { label: 'Spannung (V)', input: 'decimal' },
} as const;

export type AssetType = keyof typeof assetTypes;
export const inventoryColumns = ['inventoryNumber', 'type', 'category', 'status', 'manufacturer', 'location', 'quantity', 'condition'] as const;
export type InventoryColumn = typeof inventoryColumns[number];
export const dashboardWidgets = ['inventory', 'value', 'loans', 'defects', 'maintenance', 'categories', 'favorites', 'recent', 'activity'] as const;
export type DashboardWidget = typeof dashboardWidgets[number];

export interface UiPreferences {
  theme?: 'system' | 'dark' | 'light';
  density?: 'normal' | 'compact';
  columns?: InventoryColumn[];
  dashboard?: DashboardWidget[];
  printAfterSave?: 'ask' | 'off' | 'auto';
  defaultPrinterId?: string | null;
}
export type AssetCondition = keyof typeof conditions;
export type AssetStatus = keyof typeof availability;
export type CustomType = keyof typeof customTypes;
export type DetailKey = keyof typeof assetDetails;
export type CustomValue = string | number | boolean | null;

export interface AssetInput {
  id?: string;
  name: string;
  type: AssetType;
  categoryId?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  description?: string | null;
  serialNumber?: string | null;
  condition?: AssetCondition;
  status?: Exclude<AssetStatus, 'ARCHIVED'>;
  ownerId?: string | null;
  responsibleId?: string | null;
  tags?: string[];
  purchaseDate?: string | null;
  purchasePrice?: string | null;
  currency?: string | null;
  productUrl?: string | null;
  weight?: string | null;
  powerW?: string | null;
  notes?: string | null;
  quantity?: string;
  unit?: string | null;
  labelCopies?: number;
  details?: Partial<Record<DetailKey, string>>;
  customValues?: Record<string, CustomValue>;
}

export interface Asset extends Omit<AssetInput, 'status'> {
  id: string;
  inventoryNumber: string;
  status: AssetStatus;
  version: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  deletedAt: string | null;
  locationId: string | null;
  lastCableTest: string | null;
  lastInventoryAt: string | null;
  scanCodes?: string[];
}

export interface Category { id: string; name: string; prefix: string; parentId: string | null; version: string }
export interface CustomField {
  id: string; name: string; type: CustomType; categoryId: string | null; options: string[]; active: boolean; version: string;
}
export interface AssetFile { id: string; name: string; mime: string; size: number; kind: 'PHOTO' | 'INVOICE' | 'MANUAL'; createdAt: string }
export interface Location { id: string; name: string; code: string; parentId: string | null; notes: string | null; version: string }

export type RackFace = 'FRONT' | 'REAR' | 'BOTH';
export interface PlacementItem {
  assetId: string; inventoryNumber: string; name: string; type: AssetType; quantity: string;
  face: RackFace | null; startU: number | null; heightU: number | null;
}
export interface ContainerContents {
  unitCount: number | null; version: string; revisionAt: string; items: PlacementItem[];
  weight: { subtotal: string; unknown: number }; power: { subtotal: string; unknown: number };
}
export interface PlacementLocation {
  parent: { id: string; name: string; inventoryNumber: string } | null;
  locationId: string | null;
}
