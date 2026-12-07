// eslint-disable-next-line @typescript-eslint/no-require-imports -- Electron sandbox preloads use CommonJS.
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:' && location.pathname.endsWith('/settings.html')) {
  contextBridge.exposeInMainWorld('stageSettings', {
    get: () => ipcRenderer.invoke('stage:server:get'),
    save: (value) => ipcRenderer.invoke('stage:server:set', value),
  });
} else {
  contextBridge.exposeInMainWorld('stageDesktop', {
    version: () => ipcRenderer.invoke('stage:version'),
    notify: (id) => ipcRenderer.send('stage:notify', id),
    onNotificationClick: (callback) => {
      const wrapped = () => callback();
      ipcRenderer.on('stage:notify:click', wrapped);
      return () => ipcRenderer.removeListener('stage:notify:click', wrapped);
    },
  });
}
