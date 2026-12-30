const { contextBridge, ipcRenderer } = require('electron');

// The only thing the web app can ask the desktop shell to do about printing:
// list installed printers, and send finished ESC/POS bytes to one of them.
contextBridge.exposeInMainWorld('posPrinter', {
  list: () => ipcRenderer.invoke('printer:list'),
  print: (printerName, bytes) => ipcRenderer.invoke('printer:print', printerName, bytes),
});

// Backups of the local database: the web app streams rows to the shell, which writes the files.
contextBridge.exposeInMainWorld('posBackup', {
  begin: (kind) => ipcRenderer.invoke('backup:begin', kind),
  chunk: (id, text) => ipcRenderer.invoke('backup:chunk', id, text),
  end: (id) => ipcRenderer.invoke('backup:end', id),
  abort: (id) => ipcRenderer.invoke('backup:abort', id),
  list: () => ipcRenderer.invoke('backup:list'),
  readOpen: (name) => ipcRenderer.invoke('backup:readOpen', name),
  readLines: (id, max) => ipcRenderer.invoke('backup:readLines', id, max),
  readClose: (id) => ipcRenderer.invoke('backup:readClose', id),
  openFolder: () => ipcRenderer.invoke('backup:openFolder'),
});
