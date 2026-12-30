const { app, BrowserWindow, shell, Menu, ipcMain } = require('electron');
const path = require('path');
const { printRaw, warmUp: warmUpPrinter, shutdown: shutdownPrinter } = require('./printer.cjs');
const backup = require('./backup.cjs');

// Only one copy of the POS may run at a time (two copies would fight over the local database).
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;

const isDev = !app.isPackaged && !!process.env.ELECTRON_DEV_URL;

function isHttpUrl(url) {
  return /^https?:\/\//i.test(url);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 820,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0f1a',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  Menu.setApplicationMenu(null);
  mainWindow.once('ready-to-show', () => mainWindow.show());

  // Receipts/reports print through window.open('') + document.write, so blank
  // popups stay inside the app. Real web links (e.g. WhatsApp share) open in
  // the user's browser instead of inside the POS.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    // Only the blank windows the app itself opens for printing; anything else is refused.
    return url === 'about:blank' || url === '' ? { action: 'allow' } : { action: 'deny' };
  });

  // The app window must never navigate away from the app itself.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const appUrl = mainWindow.webContents.getURL();
    if (url !== appUrl && !url.startsWith(appUrl.split('#')[0])) {
      event.preventDefault();
      if (isHttpUrl(url)) shell.openExternal(url);
    }
  });

  if (isDev) {
    mainWindow.loadURL(process.env.ELECTRON_DEV_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

// Direct receipt printing: only the main POS window may call these.
function isFromMainWindow(event) {
  return !!mainWindow && event.sender === mainWindow.webContents;
}

ipcMain.handle('printer:list', async (event) => {
  if (!isFromMainWindow(event)) throw new Error('Not allowed');
  const printers = await mainWindow.webContents.getPrintersAsync();
  return printers.map((p) => ({ name: p.name, isDefault: !!p.isDefault }));
});

ipcMain.handle('printer:print', async (event, printerName, bytes) => {
  if (!isFromMainWindow(event)) throw new Error('Not allowed');
  const printers = await mainWindow.webContents.getPrintersAsync();
  if (!printers.some((p) => p.name === printerName)) {
    throw new Error(`Printer "${printerName}" is not installed`);
  }
  await printRaw(printerName, bytes);
});

// Backups of the local database (see backup.cjs): only the main POS window may use them.
function guarded(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isFromMainWindow(event)) throw new Error('Not allowed');
    return fn(...args);
  });
}
guarded('backup:begin', (kind) => backup.begin(kind));
guarded('backup:chunk', (id, text) => backup.chunk(id, text));
guarded('backup:end', (id) => backup.end(id));
guarded('backup:abort', (id) => backup.abort(id));
guarded('backup:list', () => backup.list());
guarded('backup:readOpen', (name) => backup.openRead(name));
guarded('backup:readLines', (id, max) => backup.readLines(id, max));
guarded('backup:readClose', (id) => backup.closeRead(id));
guarded('backup:openFolder', () => backup.openFolder());

if (gotLock) {
  app.whenReady().then(() => {
    createWindow();
    warmUpPrinter(); // so the first receipt does not wait for the print helper to start
  });
}
app.on('before-quit', shutdownPrinter);

app.on('window-all-closed', () => app.quit());
