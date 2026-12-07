export const labelFields = {
  name: 'Bezeichnung', inventoryNumber: 'Inventarnummer', manufacturer: 'Hersteller', model: 'Modell',
  type: 'Typ', location: 'Standort', revision: 'Stand der Liste', contents: 'Inhalt (Kurzliste)',
  units: 'Höheneinheiten', owner: 'Eigentümer',
} as const;

export type LabelField = keyof typeof labelFields;
export type LabelNodeKind = 'TEXT' | 'LINE' | 'BARCODE' | 'QR' | 'LOGO';

export interface LabelNode {
  kind: LabelNodeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  field?: LabelField;
  size?: number;
  color?: 'BLACK' | 'RED';
  logo?: string;
}

export interface LabelLayout {
  width: number;
  height: number;
  elements: LabelNode[];
}

export interface LabelTemplate {
  id: string;
  name: string;
  layout: LabelLayout;
  categoryId: string | null;
  version: string;
}

export const brotherMedia = {
  DK11204: { width: 17, length: 54, pins: 165, right: 0, lines: 566, color: false },
  DK11209: { width: 62, length: 29, pins: 696, right: 12, lines: 271, color: false },
  DK11201: { width: 29, length: 90, pins: 306, right: 6, lines: 991, color: false },
  DK11202: { width: 62, length: 100, pins: 696, right: 12, lines: 1109, color: false },
  DK22205: { width: 62, length: null, pins: 696, right: 12, lines: null, color: false },
  DK22251: { width: 62, length: null, pins: 696, right: 12, lines: null, color: true },
} as const;
export type BrotherMedia = keyof typeof brotherMedia;
