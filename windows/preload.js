const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('otto', {
  onPhoneUp: (cb) => ipcRenderer.on('phone-up', (_e, p) => cb(p)),
  onPhoneDown: (cb) => ipcRenderer.on('phone-down', (_e, p) => cb(p)),
  // библиотека на ПК
  loadLibrary: () => ipcRenderer.invoke('lib:load'),
  saveLibrary: (data) => ipcRenderer.invoke('lib:save', data),
  exists: (file) => ipcRenderer.invoke('lib:exists', file),
  removeFiles: (files) => ipcRenderer.invoke('lib:remove', files),
  chooseDir: () => ipcRenderer.invoke('lib:chooseDir'),
  openDir: () => ipcRenderer.invoke('lib:openDir'),
  download: (job) => ipcRenderer.invoke('lib:download', job),
  cancelDownload: (key) => ipcRenderer.invoke('lib:cancel', key),
  onProgress: (cb) => ipcRenderer.on('dl:progress', (_e, p) => cb(p)),
  localUrl: (file) => `ottofile://local/?p=${encodeURIComponent(file)}`,
});
