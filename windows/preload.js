const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('otto', {
  onPhoneUp: (cb) => ipcRenderer.on('phone-up', (_e, p) => cb(p)),
  onPhoneDown: (cb) => ipcRenderer.on('phone-down', (_e, p) => cb(p)),
  // библиотека на ПК
  loadLibrary: () => ipcRenderer.invoke('lib:load'),
  saveLibrary: (data) => ipcRenderer.invoke('lib:save', data),
  exists: (file) => ipcRenderer.invoke('lib:exists', file),
  removeFiles: (files) => ipcRenderer.invoke('lib:remove', files),
  addFiles: () => ipcRenderer.invoke('lib:addFiles'),
  chooseDir: () => ipcRenderer.invoke('lib:chooseDir'),
  openDir: () => ipcRenderer.invoke('lib:openDir'),
  download: (job) => ipcRenderer.invoke('lib:download', job),
  cancelDownload: (key) => ipcRenderer.invoke('lib:cancel', key),
  onProgress: (cb) => ipcRenderer.on('dl:progress', (_e, p) => cb(p)),
  // обновления и масштаб
  updState: () => ipcRenderer.invoke('upd:state'),
  updCheck: () => ipcRenderer.invoke('upd:check'),
  updInstall: () => ipcRenderer.invoke('upd:install'),
  updSetAuto: (on) => ipcRenderer.invoke('upd:setAuto', on),
  onUpdState: (cb) => ipcRenderer.on('upd:state', (_e, s) => cb(s)),
  setZoom: (f) => webFrame.setZoomFactor(f),
  setGlobalKeys: (list) => ipcRenderer.invoke('keys:set', list),
  onKeyAction: (cb) => ipcRenderer.on('key:action', (_e, id) => cb(id)),
  webDownload: (job) => ipcRenderer.invoke('web:download', job),
  webCancel: () => ipcRenderer.invoke('web:cancel'),
  webUpdate: () => ipcRenderer.invoke('web:update'),
  onWebState: (cb) => ipcRenderer.on('web:state', (_e, s) => cb(s)),
  onWebItem: (cb) => ipcRenderer.on('web:item', (_e, s) => cb(s)),
  winSet: (k, v) => ipcRenderer.invoke('win:set', k, v),
  chooseBackground: () => ipcRenderer.invoke('bg:choose'),
  localUrl: (file) => `ottofile://local/?p=${encodeURIComponent(file)}`,
});
