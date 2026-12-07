import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, Notification, safeStorage } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';

const localFile = fileURLToPath(new URL('../resources/settings.html', import.meta.url));
const localUrl = pathToFileURL(localFile).href;
const preload = fileURLToPath(new URL('../resources/preload.cjs', import.meta.url));
let settingsWindow: BrowserWindow | null = null;
let stageWindow: BrowserWindow | null = null;
let server: string | null = null;
let pendingLink: string | undefined;
const announced = new Map<string, number>();
const identifier = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function assetLink(args: string[]) {
  const argument = args.find((entry) => entry.startsWith('stageinventory://') && entry.length < 512);
  if (!argument) return;
  const link = URL.parse(argument);
  if (!link || link.host !== 'asset' || (link.pathname && link.pathname !== '/') || link.username || link.password || link.hash) return;
  const workspace = link.searchParams.get('workspace');
  const asset = link.searchParams.get('asset');
  if (!workspace || !asset || !identifier.test(workspace) || !identifier.test(asset)) return;
  pendingLink = `/?${new URLSearchParams({ workspace, asset })}`;
  if (stageWindow && server) {
    const path = pendingLink;
    pendingLink = undefined;
    void stageWindow.loadURL(new URL(path, server).href).catch(configure);
  }
}
const httpsOrigin = (value: string) => {
  const url = new URL(value);
  const local = !app.isPackaged && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Gib die HTTPS-Adresse deines Servers ohne Pfad oder Anmeldedaten ein.');
  }
  return url.origin;
};

async function readServer() {
  const file = join(app.getPath('userData'), 'server.dat');
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    return httpsOrigin(safeStorage.decryptString(await readFile(file)));
  } catch {
    return null;
  }
}

async function persist(origin: string) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Der geschützte Windows-Speicher ist nicht verfügbar.');
  const folder = app.getPath('userData');
  await mkdir(folder, { recursive: true });
  const target = join(folder, 'server.dat');
  await writeFile(`${target}.new`, safeStorage.encryptString(origin));
  await rename(`${target}.new`, target);
}

function permit(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, kind: 'local' | 'stage') {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return false;
  if (kind === 'local') return frame.url === localUrl && event.sender === settingsWindow?.webContents;
  if (!server || event.sender !== stageWindow?.webContents) return false;
  try { return new URL(frame.url).origin === server; } catch { return false; }
}

function windowOptions() {
  return { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true };
}

function configure() {
  if (settingsWindow && !settingsWindow.isDestroyed()) { settingsWindow.focus(); return; }
  const window = new BrowserWindow({ width: 580, height: 420, title: 'STAGE INVENTORY – Server', autoHideMenuBar: true,
    resizable: false, webPreferences: windowOptions() });
  settingsWindow = window;
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.on('closed', () => { settingsWindow = null; });
  void window.loadFile(localFile);
}

function loadStage(origin: string) {
  stageWindow?.close();
  const window = new BrowserWindow({
    width: 1340, height: 880, minWidth: 560, minHeight: 450, backgroundColor: '#101114',
    title: 'STAGE INVENTORY', webPreferences: { ...windowOptions(), partition: `persist:stage-${new URL(origin).host}` },
  });
  stageWindow = window;
  const allow = (url: string) => {
    try { return new URL(url).origin === origin; } catch { return false; }
  };
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (!allow(url)) event.preventDefault(); });
  window.webContents.on('will-redirect', (event, url) => { if (!allow(url)) event.preventDefault(); });
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(contents === window.webContents && allow(details.requestingUrl) && permission === 'media'
      && 'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'video');
  });
  window.webContents.session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    contents === window.webContents && allow(requestingOrigin) && permission === 'media' && details.mediaType === 'video');
  window.webContents.on('did-fail-load', (_event, code, _description, _target, mainFrame) => {
    if (mainFrame && code !== -3) configure();
  });
  window.on('closed', () => { if (stageWindow === window) stageWindow = null; });
  const path = pendingLink ?? '/';
  pendingLink = undefined;
  void window.loadURL(new URL(path, origin).href).catch(configure);
}

async function start() {
  assetLink(process.argv);
  app.setAppUserModelId('de.stage.inventory');
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Datei', submenu: [{ label: 'Server-Adresse ändern', click: configure }, { type: 'separator' }, { label: 'Beenden', role: 'quit' }] },
    { label: 'Ansicht', submenu: [{ label: 'Neu laden', role: 'reload' }, { label: 'Vergrößern', role: 'zoomIn' },
      { label: 'Verkleinern', role: 'zoomOut' }, { label: 'Originalgröße', role: 'resetZoom' }] },
  ]));
  ipcMain.handle('stage:server:get', (event) => permit(event, 'local') ? server : null);
  ipcMain.handle('stage:version', (event) => permit(event, 'stage') ? app.getVersion() : null);
  ipcMain.handle('stage:server:set', async (event, value: unknown) => {
    if (!permit(event, 'local') || typeof value !== 'string' || value.length > 255) return { error: 'Ungültige Adresse.' };
    try {
      const origin = httpsOrigin(value.trim());
      await persist(origin);
      server = origin;
      loadStage(origin);
      settingsWindow?.close();
      return { ok: true };
    } catch (issue) {
      return { error: issue instanceof Error ? issue.message : 'Die Serveradresse konnte nicht gespeichert werden.' };
    }
  });
  ipcMain.on('stage:notify', (event, id: unknown) => {
    if (!permit(event, 'stage') || typeof id !== 'string' || !identifier.test(id)) return;
    const now = Date.now();
    for (const [previous, shown] of announced) if (now - shown > 86400_000) announced.delete(previous);
    if (announced.has(id) || announced.size >= 1000 || !Notification.isSupported()) return;
    announced.set(id, now);
    const notice = new Notification({ title: 'STAGE INVENTORY', body: 'Eine neue Erinnerung ist verfügbar.' });
    notice.on('click', () => {
      if (!stageWindow || stageWindow.isDestroyed()) return;
      stageWindow.show(); stageWindow.focus(); stageWindow.webContents.send('stage:notify:click');
    });
    notice.show();
  });
  server = await readServer();
  if (server) loadStage(server);
  else configure();
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', (_event, args) => {
    assetLink(args);
    const window = stageWindow ?? settingsWindow;
    window?.show();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(start).catch(() => {
    console.error('STAGE INVENTORY konnte nicht gestartet werden.');
    app.exit(1);
  });
} else app.quit();
