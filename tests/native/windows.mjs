import { _electron as electron, expect } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const profile = await mkdtemp(join(tmpdir(), 'stage-desktop-smoke-'));
const executablePath = fileURLToPath(new URL('../../apps/desktop/release/win-unpacked/STAGE INVENTORY.exe', import.meta.url));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath, env, args: [`--user-data-dir=${profile}`, '--disable-gpu'], timeout: 20_000 });
try {
  const page = await app.firstWindow();
  await expect(page.getByRole('heading', { name: 'Server verbinden' })).toBeVisible();
  for (const url of ['http://127.0.0.1:3000', 'https://inventory.example.test/pfad']) {
    await page.getByLabel('Server-Adresse').fill(url);
    await page.getByRole('button', { name: 'Verbinden' }).click();
    await expect(page.getByRole('alert')).toContainText('Gib die HTTPS-Adresse');
  }
  const isolated = await app.evaluate(({ BrowserWindow }) => {
    const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return prefs.sandbox === true && prefs.contextIsolation === true && prefs.nodeIntegration === false;
  });
  if (!isolated) throw new Error('Das Windows-Fenster ist nicht ausreichend isoliert.');
  console.log('Windows-Start, Serverdialog, HTTPS-Prüfung und Fensterisolation bestanden.');
} finally { await app.close(); }
