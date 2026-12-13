// The program's door to the computer. In Electron it is the preload API
// (electron/preload.cjs); in a plain browser (for testing) the same calls are
// kept in IndexedDB and dialogs become file pickers and downloads.

export interface DocEntry {
  file: string;
  mtime: number;
}
export interface FileFilter {
  name: string;
  extensions: string[];
}
export interface Platform {
  electron: boolean;
  store: {
    read(name: string): Promise<string | null>;
    write(name: string, text: string): Promise<void>;
    readBin(name: string): Promise<Uint8Array | null>;
    writeBin(name: string, bytes: Uint8Array): Promise<void>;
  };
  docs: {
    list(): Promise<DocEntry[]>;
    read(file: string): Promise<string>;
    write(file: string, text: string): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    trash(file: string): Promise<void>;
    reveal(file?: string): Promise<void>;
  };
  dialog: {
    open(filters: FileFilter[]): Promise<{ name: string; text: string } | null>;
    openBin(filters: FileFilter[]): Promise<{ name: string; bytes: Uint8Array } | null>;
    save(name: string, filters: FileFilter[], data: string | Uint8Array): Promise<string | null>;
    /** One picture per sheet: asks the name once (`name` without extension). */
    savePages(name: string, ext: string, datas: Uint8Array[]): Promise<string[] | null>;
    /** Several files into a folder the person picks (giving the work in): their paths. */
    saveFiles(files: { name: string; bytes: Uint8Array }[]): Promise<string[] | null>;
  };
  exportPdf(name: string): Promise<string | null>;
  /** The sheets on the screen as PDF (none in a browser). */
  pdfBytes?(): Promise<Uint8Array>;
  /** Tells Windows the theme, so the window buttons match it. */
  setTheme?(theme: 'system' | 'light' | 'dark'): void;
  /** The system clipboard (a picture too); in a browser, navigator.clipboard. */
  copy?: { image(png: Uint8Array): Promise<void>; text(text: string): Promise<void> };
  /** The installed program's updates (none in a browser). */
  updates?: { onReady(cb: (version: string) => void): void; install(): Promise<void> };
}

declare global {
  interface Window {
    hb?: Omit<Platform, 'electron'>;
  }
}

// ------------------------------------------------------------ browser stand-in

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('handbook2', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('store');
      r.result.createObjectStore('docs');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx<T>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const r = f(db.transaction(store, mode).objectStore(store));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function pickFile(filters: FileFilter[]): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = filters.flatMap((f) => f.extensions.map((e) => `.${e}`)).join(',');
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

function download(name: string, data: string | Uint8Array) {
  const blob = new Blob([typeof data === 'string' ? data : new Uint8Array(data)]);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return name;
}

const browser: Platform = {
  electron: false,
  store: {
    read: async (name) => (await tx<string | undefined>('store', 'readonly', (s) => s.get(name))) ?? null,
    write: async (name, text) => void (await tx('store', 'readwrite', (s) => s.put(text, name))),
    readBin: async (name) => (await tx<Uint8Array | undefined>('store', 'readonly', (s) => s.get(name))) ?? null,
    writeBin: async (name, bytes) => void (await tx('store', 'readwrite', (s) => s.put(bytes, name))),
  },
  docs: {
    list: async () => {
      const keys = (await tx<IDBValidKey[]>('docs', 'readonly', (s) => s.getAllKeys())) as string[];
      const vals = await tx<{ mtime: number }[]>('docs', 'readonly', (s) => s.getAll());
      return keys.map((file, i) => ({ file, mtime: vals[i].mtime }));
    },
    read: async (file) => {
      const v = await tx<{ text: string } | undefined>('docs', 'readonly', (s) => s.get(file));
      if (!v) throw new Error('Нет такого документа');
      return v.text;
    },
    write: async (file, text) => void (await tx('docs', 'readwrite', (s) => s.put({ text, mtime: Date.now() }, file))),
    rename: async (from, to) => {
      const v = await tx<{ text: string; mtime: number }>('docs', 'readonly', (s) => s.get(from));
      await tx('docs', 'readwrite', (s) => s.put(v, to));
      await tx('docs', 'readwrite', (s) => s.delete(from));
    },
    trash: async (file) => void (await tx('docs', 'readwrite', (s) => s.delete(file))),
    reveal: async () => {},
  },
  dialog: {
    open: async (filters) => {
      const f = await pickFile(filters);
      return f ? { name: f.name, text: await f.text() } : null;
    },
    openBin: async (filters) => {
      const f = await pickFile(filters);
      return f ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : null;
    },
    save: async (name, _f, data) => download(name, data),
    savePages: async (name, ext, datas) => datas.map((d, i) => download(datas.length === 1 ? `${name}.${ext}` : `${name} — лист ${i + 1}.${ext}`, d)),
    saveFiles: async (files) => files.map((f) => download(f.name, f.bytes)),
  },
  exportPdf: async () => {
    window.print();
    return null;
  },
};

export const platform: Platform = window.hb ? { electron: true, ...window.hb } : browser;
