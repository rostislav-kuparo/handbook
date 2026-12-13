// Handbook 2: the window, files and dialogs. Everything else lives in the page.
const { app, BrowserWindow, Menu, ipcMain, dialog, nativeTheme, shell, protocol, net, clipboard, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { pathToFileURL } = require('node:url');

const DEV_URL = process.env.HB_DEV_URL;
const DIST = path.join(__dirname, '..', 'dist');
// Documents are ordinary files the person can see; the handwriting lives with the program.
// Its own folder, apart from the old version's (app.handbook.editor).
// HB_DATA: everything in one test folder instead (checking builds without touching real files).
app.setPath('userData', process.env.HB_DATA ?? path.join(app.getPath('appData'), 'Handbook 2'));
const DOCS = process.env.HB_DATA ? path.join(process.env.HB_DATA, 'docs') : path.join(app.getPath('documents'), 'Handbook');
const DATA = app.getPath('userData');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const BAR_HEIGHT = 40;
const overlay = () => ({
  color: '#00000000',
  symbolColor: nativeTheme.shouldUseDarkColors ? '#f2f2f2' : '#111111',
  height: BAR_HEIGHT,
});

let win;
// No menu: Alt is the page's own (it shows what is where), not a hidden menu bar's.
Menu.setApplicationMenu(null);
function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: 'Handbook',
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(),
    backgroundMaterial: 'mica',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  // For checking the build: a picture of the window, then quit.
  // Test hook: HB_SNAP_DESK drops that photo onto the window first; HB_SNAP takes a picture of the window;
  // HB_SNAP_PDF saves the PDF there through Ctrl+P (no dialog).
  if (process.env.HB_SNAP) {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const ms = Number(process.env.HB_SNAP_MS ?? 6000);
    win.webContents.once('did-finish-load', async () => {
      if (process.env.HB_SNAP_DESK) {
        await wait(3000);
        const b64 = (await fs.readFile(process.env.HB_SNAP_DESK)).toString('base64');
        const ext = (/\.(\w+)$/.exec(process.env.HB_SNAP_DESK)?.[1] ?? 'jpg').toLowerCase();
        const type = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }[ext] ?? 'image/jpeg';
        await win.webContents.executeJavaScript(`(async () => {
          const bytes = Uint8Array.from(atob('${b64}'), (c) => c.charCodeAt(0));
          const dt = new DataTransfer();
          dt.items.add(new File([bytes], 'task.${ext}', { type: '${type}' }));
          window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, cancelable: true }));
        })()`);
      }
      await wait(ms);
      // HB_SNAP_JS: a script run in the page before the picture (checking a build by hand-made steps).
      if (process.env.HB_SNAP_JS) console.log('HB_SNAP_JS:', JSON.stringify(await win.webContents.executeJavaScript(await fs.readFile(process.env.HB_SNAP_JS, 'utf8'))));
      await fs.writeFile(process.env.HB_SNAP, (await win.webContents.capturePage()).toPNG());
      if (process.env.HB_SNAP_PDF) {
        await win.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }))`);
        for (let i = 0; i < 100 && !fsSync.existsSync(process.env.HB_SNAP_PDF); i++) await wait(200);
      }
      app.quit();
    });
  }
  // Links open in the browser, never inside the program.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(DEV_URL ?? 'app://')) e.preventDefault();
  });
  if (DEV_URL) win.loadURL(DEV_URL);
  else win.loadURL('app://handbook/index.html');
}

nativeTheme.on('updated', () => win?.setTitleBarOverlay(overlay()));

/** A file inside a folder (or its «desks» subfolder, or a document's «history» folder): no climbing out of it. */
function inside(dir, name) {
  const p = path.resolve(dir, String(name));
  const rel = path.relative(path.resolve(dir), path.dirname(p));
  if (rel !== '' && rel !== 'desks' && !/^history[\\/][\w.-]+$/.test(rel)) throw new Error('Недопустимое имя файла');
  return p;
}

async function writeAtomic(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

ipcMain.handle('store:read', async (_e, name) => {
  try {
    return await fs.readFile(inside(DATA, name), 'utf8');
  } catch {
    return null;
  }
});
ipcMain.handle('store:write', (_e, name, text) => writeAtomic(inside(DATA, name), text));
ipcMain.handle('store:readBin', async (_e, name) => {
  try {
    return new Uint8Array(await fs.readFile(inside(DATA, name)));
  } catch {
    return null;
  }
});
ipcMain.handle('store:writeBin', (_e, name, bytes) => writeAtomic(inside(DATA, name), Buffer.from(bytes)));

ipcMain.handle('docs:list', async () => {
  await fs.mkdir(DOCS, { recursive: true });
  const names = (await fs.readdir(DOCS)).filter((n) => n.endsWith('.handbook'));
  const out = [];
  for (const name of names) {
    const st = await fs.stat(path.join(DOCS, name));
    out.push({ file: name, mtime: st.mtimeMs });
  }
  return out;
});
ipcMain.handle('docs:read', (_e, file) => fs.readFile(inside(DOCS, file), 'utf8'));
ipcMain.handle('docs:write', (_e, file, text) => writeAtomic(inside(DOCS, file), text));
ipcMain.handle('docs:rename', async (_e, from, to) => {
  const target = inside(DOCS, to);
  try {
    await fs.access(target);
    throw new Error('Файл с таким именем уже есть');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  await fs.rename(inside(DOCS, from), target);
});
// Deleted documents go to the Recycle Bin, never away for good.
ipcMain.handle('docs:trash', (_e, file) => shell.trashItem(inside(DOCS, file)));
ipcMain.handle('docs:reveal', (_e, file) => shell.showItemInFolder(file ? inside(DOCS, file) : DOCS));

ipcMain.handle('dialog:open', async (_e, filters) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  return { name: path.basename(file), text: await fs.readFile(file, 'utf8') };
});

ipcMain.handle('dialog:openBin', async (_e, filters) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  return { name: path.basename(file), bytes: new Uint8Array(await fs.readFile(file)) };
});

// Several pictures at once (one per sheet): the name is asked once, the rest are numbered beside it.
ipcMain.handle('dialog:savePages', async (_e, defaultName, ext, datas) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('pictures'), `${defaultName}.${ext}`),
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  if (r.canceled || !r.filePath) return null;
  const base = r.filePath.replace(new RegExp(`\\.${ext}$`, 'i'), '');
  const paths = datas.length === 1 ? [`${base}.${ext}`] : datas.map((_, i) => `${base} — лист ${i + 1}.${ext}`);
  for (const [i, d] of datas.entries()) await fs.writeFile(paths[i], Buffer.from(d));
  shell.showItemInFolder(paths[0]);
  return paths;
});

async function saveAs(defaultName, filters, data) {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), defaultName), filters });
  if (r.canceled || !r.filePath) return null;
  await fs.writeFile(r.filePath, data);
  return r.filePath;
}
ipcMain.handle('dialog:save', (_e, defaultName, filters, data) =>
  saveAs(defaultName, filters, typeof data === 'string' ? data : Buffer.from(data)),
);
ipcMain.handle('shell:show', (_e, file) => shell.showItemInFolder(file));
ipcMain.handle('clipboard:image', (_e, bytes) => clipboard.writeImage(nativeImage.createFromBuffer(Buffer.from(bytes))));
ipcMain.handle('clipboard:text', (_e, text) => clipboard.writeText(String(text)));
ipcMain.handle('theme:set', (_e, theme) => {
  if (['system', 'light', 'dark'].includes(theme)) nativeTheme.themeSource = theme;
});

// Giving the work in: the files into a folder chosen once (the last one is offered again).
let giveInDir = null;
ipcMain.handle('dialog:saveFiles', async (_e, files) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Куда сдать работу',
    defaultPath: giveInDir ?? app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  giveInDir = r.filePaths[0];
  const out = [];
  for (const f of files) {
    const name = String(f.name).replace(/[\\/:*?"<>|]+/g, '_');
    const file = path.join(giveInDir, name);
    if (!file.startsWith(giveInDir)) continue;
    await fs.writeFile(file, Buffer.from(f.bytes));
    out.push(file);
  }
  if (out[0]) shell.showItemInFolder(out[0]);
  return out;
});

// The sheets as PDF bytes (for giving in: no dialog of its own).
ipcMain.handle('pdf:bytes', async () =>
  win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'none' }, preferCSSPageSize: true }),
);

// PDF: the page prints itself (its print styles show only the sheets).
ipcMain.handle('pdf:export', async (_e, defaultName) => {
  const bytes = await win.webContents.printToPDF({
    pageSize: 'A4',
    printBackground: true,
    margins: { marginType: 'none' },
    preferCSSPageSize: true,
  });
  if (process.env.HB_SNAP_PDF) return fs.writeFile(process.env.HB_SNAP_PDF, bytes).then(() => process.env.HB_SNAP_PDF);
  return saveAs(defaultName, [{ name: 'PDF', extensions: ['pdf'] }], bytes);
});

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
    if (!file.startsWith(DIST)) return new Response('nope', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  // The page may only load itself: no scripts or connections from elsewhere.
  require('electron').session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    if (DEV_URL) return cb({});
    cb({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; worker-src 'self' blob:",
        ],
      },
    });
  });
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
  checkUpdates();
});

// ------------------------------------------------------------------ updates
// The installed program looks for a newer version on GitHub a little after
// it starts, downloads it quietly and puts it in when the window closes; the
// page may offer to restart at once. Nothing happens while developing or testing.
let updater = null;
function checkUpdates() {
  if (!app.isPackaged || process.env.HB_SNAP || process.env.HB_NO_UPDATE) return;
  try {
    updater = require('electron-updater').autoUpdater;
  } catch {
    return;
  }
  updater.allowPrerelease = /-/.test(app.getVersion());
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.logger = null;
  updater.on('update-downloaded', (info) => win?.webContents.send('update:ready', info.version));
  // No connection, no release yet: the program simply stays as it is.
  updater.on('error', () => {});
  setTimeout(() => updater.checkForUpdates().catch(() => {}), 8000);
}
ipcMain.handle('update:install', () => updater?.quitAndInstall(false, true));
app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());
