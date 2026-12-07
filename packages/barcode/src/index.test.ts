import { BinaryBitmap, Code128Reader, HybridBinarizer, QRCodeReader, RGBLuminanceSource } from '@zxing/library';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { brotherRaster, dots, rasterPage, renderLabel } from './index.js';

async function read(png: Buffer, code: 'qr' | 'code128') {
  const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
  const image = new RGBLuminanceSource(new Uint8ClampedArray(data), info.width, info.height);
  const bitmap = new BinaryBitmap(new HybridBinarizer(image));
  const reader = code === 'qr' ? new QRCodeReader() : new Code128Reader();
  return reader.decode(bitmap).getText();
}

describe('T09 – Etikett und Brother-Raster', () => {
  const values = { fields: {}, code: 'DEV-000047', qr: 'https://inventory.example.test/p/test-etikett' };
  it('rendert decodierbaren Code 128 und QR mit 300-dpi-Abmessungen', async () => {
    const code = await renderLabel({ width: 62, height: 29, elements: [{ kind: 'BARCODE', x: 3, y: 8, width: 56, height: 13 }] }, values);
    const qr = await renderLabel({ width: 29, height: 29, elements: [{ kind: 'QR', x: 3, y: 3, width: 23, height: 23 }] }, values);
    expect(await read(code, 'code128')).toBe(values.code);
    expect(await read(qr, 'qr')).toBe(values.qr);
    const info = await sharp(code).metadata();
    expect(info.width).toBe(dots(62));
    expect(info.height).toBe(dots(29));
    expect(info.density).toBe(300);
  });

  it('erzeugt 90-Byte-Rasterzeilen und nur für DK-22251 zwei Farbkanäle', async () => {
    const layout = { width: 62, height: 29, elements: [
      { kind: 'LINE' as const, x: 4, y: 8, width: 10, height: 2, color: 'RED' as const },
    ] };
    const png = await renderLabel(layout, values);
    const page = await rasterPage(png, layout, 'DK11209');
    expect(page.width).toBe(696);
    expect(page.height).toBe(271);
    const raw = brotherRaster([page], 'DK11209', false);
    expect(raw.subarray(400, 402)).toEqual(Buffer.from([27, 64]));
    expect(raw.at(-1)).toBe(26);
    expect(() => brotherRaster([page], 'DK11209', true)).toThrow('DK-22251');
    const continuous = await rasterPage(png, layout, 'DK22251');
    const red = brotherRaster([continuous, continuous], 'DK22251', true);
    expect(red.includes(Buffer.from([0x77, 1, 90]))).toBe(true);
    expect(red.includes(Buffer.from([0x77, 2, 90]))).toBe(true);
    expect(red.at(-1)).toBe(26);
  });
});
