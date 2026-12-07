import bwipjs from 'bwip-js';
import sharp from 'sharp';
import { brotherMedia } from '@stage/shared';
import type { BrotherMedia, LabelField, LabelLayout, LabelNode } from '@stage/shared';

const DPI = 300;
export const dots = (millimeters: number) => Math.round(millimeters * DPI / 25.4);
const ink = { BLACK: '#000000', RED: '#d00000' };

export class LabelError extends Error {}

interface Values { fields: Partial<Record<LabelField, string>>; code: string; qr: string }

export function validateLayout(layout: LabelLayout) {
  if (layout.width < 12 || layout.width > 1000 || layout.height < 12 || layout.height > 1000
    || Math.min(layout.width, layout.height) > 62 || layout.elements.length === 0 || layout.elements.length > 40) {
    throw new LabelError('Das Etikett liegt außerhalb des unterstützten Größenbereichs.');
  }
  for (const element of layout.elements) {
    if (element.x < 0 || element.y < 0 || element.width < .25 || element.height < .25
      || element.x + element.width > layout.width + 0.00001 || element.y + element.height > layout.height + 0.00001) {
      throw new LabelError('Ein Element reicht über das Etikett hinaus.');
    }
    if (element.kind === 'TEXT' && !element.field && !element.text?.trim()) throw new LabelError('Ein Textfeld benötigt Text oder ein Datenfeld.');
    if (element.kind === 'LOGO' && !element.logo) throw new LabelError('Wähle für das Logoelement eine PNG- oder JPEG-Datei.');
  }
}

async function barcode(element: LabelNode, value: string, width: number, height: number) {
  const qr = element.kind === 'QR';
  for (let scale = Math.min(7, Math.floor(Math.min(width, height) / 18)); scale >= 1; scale--) {
    const data = await bwipjs.toBuffer({
      bcid: qr ? 'qrcode' : 'code128', text: value, scale,
      ...(qr ? { eclevel: 'M', padding: 4 } : {
        height: Math.max(1, (height - 2 * scale - 2) * 25.4 / 72 / scale),
        paddingwidth: 10, paddingheight: 1,
      }),
      barcolor: '000000', backgroundcolor: 'FFFFFF',
    });
    const dimensions = await sharp(data).metadata();
    if (dimensions.width <= width && dimensions.height <= height) {
      return { data, width: dimensions.width, height: dimensions.height };
    }
  }
  throw new LabelError(qr ? 'Das QR-Feld ist für diese Daten zu klein.' : 'Das Barcodefeld ist für diese Inventarnummer zu klein.');
}

function markup(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[character] ?? '');
}

export async function renderLabel(layout: LabelLayout, values: Values) {
  validateLayout(layout);
  const width = dots(layout.width);
  const height = dots(layout.height);
  const overlays: Parameters<ReturnType<typeof sharp>['composite']>[0] = [];
  for (const element of layout.elements) {
    const x = dots(element.x);
    const y = dots(element.y);
    const w = Math.min(width - x, dots(element.x + element.width) - x);
    const h = Math.min(height - y, dots(element.y + element.height) - y);
    const color = ink[element.color ?? 'BLACK'];
    if (element.kind === 'QR' || element.kind === 'BARCODE') {
      const printed = await barcode(element, element.kind === 'QR' ? values.qr : values.code, w, h);
      overlays.push({ input: printed.data, left: x + Math.floor((w - printed.width) / 2), top: y + Math.floor((h - printed.height) / 2) });
    } else if (element.kind === 'LINE') {
      const line = await sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
      overlays.push({ input: line, left: x, top: y });
    } else if (element.kind === 'LOGO' && element.logo) {
      const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(element.logo);
      if (!match?.[2]) throw new LabelError('Nur eingebettete PNG- und JPEG-Logos sind zulässig.');
      try {
        const input = sharp(Buffer.from(match[2], 'base64'), { limitInputPixels: 10000000 });
        const info = await input.metadata();
        if (info.format !== match[1]) throw new LabelError('Das Logoformat stimmt nicht mit den Bilddaten überein.');
        const { data } = await input.resize(w, h, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
          .ensureAlpha().png().toBuffer({ resolveWithObject: true });
        overlays.push({ input: data, left: x, top: y });
      } catch {
        throw new LabelError('Das Logo konnte nicht gelesen werden.');
      }
    } else if (element.kind === 'TEXT') {
      const content = element.field ? values.fields[element.field] ?? '' : element.text ?? '';
      if (!content.trim()) continue;
      const render = (text: string) => sharp({ text: {
        text: `<span foreground="${color}">${markup(text)}</span>`,
        font: `sans ${element.size ?? 9}`, width: w, rgba: true, dpi: DPI, wrap: 'word-char',
      } }).png().toBuffer({ resolveWithObject: true });
      let output = await render(content);
      if (element.field && output.info.height > h) {
        const characters = Array.from(content);
        let lower = 0;
        let upper = characters.length;
        while (lower < upper) {
          const middle = Math.ceil((lower + upper) / 2);
          const candidate = await render(`${characters.slice(0, middle).join('')}…`);
          if (candidate.info.width <= w && candidate.info.height <= h) {
            lower = middle;
            output = candidate;
          } else upper = middle - 1;
        }
      }
      if (output.info.width > w || output.info.height > h) throw new LabelError('Ein Textfeld passt nicht auf das Etikett.');
      overlays.push({ input: output.data, left: x, top: y });
    }
  }
  return sharp({ create: { width, height, channels: 3, background: '#ffffff' } })
    .composite(overlays).withMetadata({ density: DPI }).png().toBuffer();
}

interface Page { pixels: Buffer; width: number; height: number }

export async function rasterPage(png: Buffer, layout: LabelLayout, media: BrotherMedia) {
  const profile = brotherMedia[media];
  const normal = layout.width === profile.width && (profile.length === null || layout.height === profile.length);
  const rotated = !normal && layout.height === profile.width && (profile.length === null || layout.width === profile.length);
  if (!normal && !rotated) throw new LabelError('Etikettenformat und bestätigte Rolle passen nicht zusammen.');
  const millimeters = rotated ? layout.width : layout.height;
  const lines = profile.lines ?? dots(millimeters) - 70;
  if (lines < 93 || lines > 11710) throw new LabelError('Die Etikettenlänge liegt außerhalb der Druckergrenzen.');
  const source = sharp(png).rotate(rotated ? 90 : 0).flatten({ background: '#ffffff' }).removeAlpha();
  const physicalWidth = dots(profile.width);
  const physicalHeight = dots(millimeters);
  const crop = {
    left: Math.floor((physicalWidth - profile.pins) / 2), top: Math.floor((physicalHeight - lines) / 2),
    width: profile.pins, height: lines,
  };
  const rendered = await source.toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const image = rendered.data;
  if (rendered.info.width !== physicalWidth || rendered.info.height !== physicalHeight || rendered.info.channels !== 3) {
    throw new LabelError('Die Auflösung des Etiketts passt nicht zum Rollenprofil.');
  }
  for (let y = 0; y < physicalHeight; y++) {
    for (let x = 0; x < physicalWidth; x++) {
      if (x >= crop.left && x < crop.left + crop.width && y >= crop.top && y < crop.top + crop.height) continue;
      const index = (y * physicalWidth + x) * 3;
      if (Math.min(image[index] ?? 255, image[index + 1] ?? 255, image[index + 2] ?? 255) < 225) {
        throw new LabelError('Die Gestaltung ragt in den nicht bedruckbaren Bereich der Rolle.');
      }
    }
  }
  const pixels = Buffer.alloc(crop.width * crop.height * 3);
  const rowLength = crop.width * 3;
  for (let y = 0; y < crop.height; y++) {
    const start = ((y + crop.top) * physicalWidth + crop.left) * 3;
    image.copy(pixels, y * rowLength, start, start + rowLength);
  }
  return { pixels, width: crop.width, height: crop.height };
}

export function brotherRaster(pages: Page[], media: BrotherMedia, twoColor: boolean) {
  const profile = brotherMedia[media];
  if (!pages.length || (twoColor && !profile.color)) throw new LabelError('Schwarz-Rot-Druck erfordert DK-22251.');
  const data = [Buffer.alloc(400), Buffer.from([0x1b, 0x40])];
  for (const [pageIndex, page] of pages.entries()) {
    if (page.width !== profile.pins || page.pixels.length !== page.width * page.height * 3) throw new LabelError('Ungültiger Rasterbereich.');
    const length = Buffer.alloc(4);
    length.writeUInt32LE(page.height);
    data.push(
      Buffer.from([0x1b, 0x69, 0x61, 0x01, 0x1b, 0x69, 0x21, 0x00]),
      Buffer.from([0x1b, 0x69, 0x7a, profile.length ? 0x0e : 0x06, profile.length ? 0x0b : 0x0a, profile.width, profile.length ?? 0]),
      length, Buffer.from([pageIndex ? 1 : 0, 0]),
      Buffer.from([0x1b, 0x69, 0x4d, 0x40, 0x1b, 0x69, 0x41, 1, 0x1b, 0x69, 0x4b, twoColor ? 0x09 : 0x08]),
      Buffer.from([0x1b, 0x69, 0x64, profile.length ? 0 : 35, 0, 0x4d, 0]),
    );
    for (let y = 0; y < page.height; y++) {
      const row = Buffer.alloc(twoColor ? 186 : 93);
      if (twoColor) {
        row.set([0x77, 1, 90], 0);
        row.set([0x77, 2, 90], 93);
      } else row.set([0x67, 0, 90], 0);
      for (let x = 0; x < page.width; x++) {
        const position: number = (y * page.width + x) * 3;
        const r: number = page.pixels[position] ?? 255;
        const g: number = page.pixels[position + 1] ?? 255;
        const b: number = page.pixels[position + 2] ?? 255;
        if (Math.min(r, g, b) > 165) continue;
        const red: boolean = twoColor && r > g + 35 && r > b + 35;
        const pin: number = profile.right + page.width - 1 - x;
        const offset: number = (twoColor && !red ? 96 : 3) + Math.floor(pin / 8);
        row[offset] = (row[offset] ?? 0) | (0x80 >> (pin % 8));
      }
      data.push(row);
    }
    data.push(Buffer.from([pageIndex === pages.length - 1 ? 0x1a : 0x0c]));
  }
  return Buffer.concat(data);
}
