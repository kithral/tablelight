const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tabletop', {
  send: (msg) => ipcRenderer.send('relay', msg),
  onMessage: (cb) => ipcRenderer.on('relay', (_e, msg) => cb(msg)),
  openPlayer: (displayId) => ipcRenderer.invoke('open-player', displayId),
  closePlayer: () => ipcRenderer.invoke('close-player'),
  listDisplays: () => ipcRenderer.invoke('list-displays'),
  onDisplaysChanged: (cb) => ipcRenderer.on('displays-changed', (_e, list) => cb(list)),
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),
  foundryRead: (src, dir) => ipcRenderer.invoke('foundry-read', src, dir),
  foundryDir: () => ipcRenderer.invoke('foundry-dir'),
  chooseDir: () => ipcRenderer.invoke('choose-dir'),
});
