// The page's only door to the computer: a few named calls, nothing else.
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('hb', {
  store: { read: call('store:read'), write: call('store:write'), readBin: call('store:readBin'), writeBin: call('store:writeBin') },
  docs: {
    list: call('docs:list'),
    read: call('docs:read'),
    write: call('docs:write'),
    rename: call('docs:rename'),
    trash: call('docs:trash'),
    reveal: call('docs:reveal'),
  },
  dialog: { open: call('dialog:open'), openBin: call('dialog:openBin'), save: call('dialog:save'), savePages: call('dialog:savePages'), saveFiles: call('dialog:saveFiles') },
  exportPdf: call('pdf:export'),
  pdfBytes: call('pdf:bytes'),
  show: call('shell:show'),
  setTheme: call('theme:set'),
  copy: { image: call('clipboard:image'), text: call('clipboard:text') },
  updates: {
    /** A newer version is downloaded: `version` is its number. */
    onReady: (cb) => ipcRenderer.on('update:ready', (_e, version) => cb(version)),
    install: call('update:install'),
  },
});
