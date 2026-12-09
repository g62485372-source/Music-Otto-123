const { app, BrowserWindow, Menu } = require('electron');
const path = require('path');

// Чтобы работали медиа-клавиши клавиатуры (play/pause/next/prev).
app.commandLine.appendSwitch('enable-features', 'HardwareMediaKeyHandling,MediaSessionService');
// Разрешаем автоплей следующего трека без клика.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win = null;
let bonjour = null;
let browser = null;

function ipv4Of(service) {
  const list = service.addresses || [];
  return list.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || null;
}

function startDiscovery() {
  try {
    const { Bonjour } = require('bonjour-service');
    bonjour = new Bonjour();
    browser = bonjour.find({ type: 'musicotto' });
    browser.on('up', (s) => {
      const host = ipv4Of(s);
      if (host && win && !win.isDestroyed()) {
        win.webContents.send('phone-up', { name: s.name, host, port: s.port });
      }
    });
    browser.on('down', (s) => {
      if (win && !win.isDestroyed()) win.webContents.send('phone-down', { name: s.name });
    });
  } catch (e) {
    // Автопоиск не обязателен: можно ввести адрес вручную.
    console.error('discovery failed', e);
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: '#121218',
    title: 'Music Otto',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.once('did-finish-load', startDiscovery);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(createWindow);
}

app.on('window-all-closed', () => {
  try { browser && browser.stop(); } catch (e) {}
  try { bonjour && bonjour.destroy(); } catch (e) {}
  app.quit();
});
