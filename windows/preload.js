const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('otto', {
  onPhoneUp: (cb) => ipcRenderer.on('phone-up', (_e, p) => cb(p)),
  onPhoneDown: (cb) => ipcRenderer.on('phone-down', (_e, p) => cb(p)),
});
