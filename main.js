const { app, BrowserWindow, ipcMain, dialog, shell, protocol, Menu, nativeImage, net } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');

const store = require('./lib/store');
const { buildBook } = require('./lib/book');
const kindle = require('./lib/kindle');
const mailer = require('./lib/mailer');

// Protocolo interno "app://" para servir a interface (permite fetch/módulos/workers do pdf.js).
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

function registerAppProtocol() {
  protocol.handle('app', async (req) => {
    const url = new URL(req.url);
    // app://bundle/... -> arquivos do app ; app://thumb/<id> -> miniatura de um livro
    if (url.host === 'thumb') {
      const b = store.getBook(decodeURIComponent(url.pathname.slice(1)));
      const p = b && store.thumbPath(b);
      if (!p || !fs.existsSync(p)) return new Response('', { status: 404 });
      return new Response(await fsp.readFile(p), { headers: { 'content-type': 'image/jpeg' } });
    }
    const rel = decodeURIComponent(url.pathname);
    const file = path.normalize(path.join(__dirname, rel));
    if (!file.startsWith(__dirname + path.sep)) return new Response('', { status: 403 });
    try {
      const data = await fsp.readFile(file);
      return new Response(data, {
        headers: { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' },
      });
    } catch {
      return new Response('', { status: 404 });
    }
  });
}

let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 740,
    minWidth: 820,
    minHeight: 560,
    backgroundColor: '#000000',
    frame: false,
    show: false,
    title: 'Folium',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // a conversão continua com a janela minimizada
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL('app://bundle/renderer/index.html');
  // links externos abrem no navegador
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ---------- Atualizações (Releases do GitHub) ----------
const REPO = 'jeffdevcoder/folium';

// Compara versões "1.2.10" x "1.3.0" (ignora "v" inicial e sufixos como "-beta").
function compareVersions(a, b) {
  const pa = String(a).replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// Escolhe o instalador certo para este sistema entre os arquivos da Release.
function pickAsset(assets) {
  const find = (re) => assets.find((a) => re.test(a.name));
  if (process.platform === 'win32') return find(/\.exe$/i);
  if (process.platform === 'darwin') return find(new RegExp(`${process.arch}\\.dmg$`, 'i')) || find(/\.dmg$/i);
  if (process.env.APPIMAGE) return find(/\.AppImage$/i) || find(/\.deb$/i);
  return find(/\.deb$/i) || find(/\.AppImage$/i);
}

async function checkForUpdate() {
  let res;
  try {
    res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Folium' },
    });
  } catch {
    throw new Error('Sem conexão com a internet.');
  }
  if (res.status === 404) throw new Error('Nenhuma versão publicada ainda.');
  if (res.status === 403 || res.status === 429) throw new Error('O GitHub limitou as consultas. Tente de novo em alguns minutos.');
  if (!res.ok) throw new Error(`O GitHub respondeu com erro (${res.status}).`);
  const rel = await res.json();
  const current = app.getVersion();
  const latest = String(rel.tag_name || '').replace(/^v/i, '');
  const asset = pickAsset(Array.isArray(rel.assets) ? rel.assets : []);
  return {
    current,
    latest,
    hasUpdate: !!latest && compareVersions(latest, current) > 0,
    pageUrl: rel.html_url,
    downloadUrl: asset ? asset.browser_download_url : rel.html_url,
    fileName: asset ? asset.name : null,
    size: asset ? asset.size : null,
  };
}

// ---------- Conversões em andamento ----------
const jobs = new Map(); // id -> { pages: [] }

const publicBook = (b) => ({ ...b, hasThumb: !!b.thumb });

function registerIpc() {
  // Janela
  ipcMain.on('win:minimize', () => win?.minimize());
  ipcMain.on('win:maximize', () => (win?.isMaximized() ? win.unmaximize() : win?.maximize()));
  ipcMain.on('win:close', () => win?.close());

  // Seleção de PDF
  ipcMain.handle('pdf:pick', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Escolha um PDF',
      properties: ['openFile'],
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    return { name: path.basename(p), data: await fsp.readFile(p) };
  });

  // Conversão incremental: begin -> page (N vezes) -> finish
  ipcMain.handle('book:begin', () => {
    const id = crypto.randomUUID();
    jobs.set(id, { pages: [] });
    return id;
  });

  ipcMain.handle('book:page', (_e, jobId, page) => {
    const job = jobs.get(jobId);
    if (!job) throw new Error('Conversão cancelada.');
    if (page.kind === 'text') {
      job.pages.push({ kind: 'text', blocks: Array.isArray(page.blocks) ? page.blocks : [] });
    } else {
      job.pages.push({
        kind: 'image',
        data: Buffer.from(page.data), // EPUB
        width: page.width,
        height: page.height,
        kindle: Buffer.from(page.kindle), // MOBI (envio USB), tons de cinza
      });
    }
    return job.pages.length;
  });

  ipcMain.handle('book:cancel', (_e, jobId) => {
    jobs.delete(jobId);
    return true;
  });

  ipcMain.handle('book:finish', async (_e, jobId, meta) => {
    const job = jobs.get(jobId);
    if (!job) throw new Error('Conversão cancelada.');
    jobs.delete(jobId);
    store.ensure();
    const title = (meta.title || '').trim() || 'Sem título';
    const mode = meta.mode === 'fixed' ? 'fixed' : 'reflow';
    const c = meta.cover;
    const cover = c
      ? { data: Buffer.from(c.data), width: c.width, height: c.height, kindle: Buffer.from(c.kindle), custom: !!c.custom }
      : null;
    const { epub: buf, kindle: kindleBuf, kindleExt, asin } = await buildBook({ mode, title, pages: job.pages, cover });
    const id = crypto.randomUUID();
    const file = `${id}.epub`;
    await fsp.writeFile(path.join(store.booksDir(), file), buf);
    const mobi = `${id}.${kindleExt}`; // arquivo do envio pelo cabo
    await fsp.writeFile(path.join(store.booksDir(), mobi), kindleBuf);
    let thumb = null;
    if (meta.thumb) {
      thumb = `${id}.jpg`;
      await fsp.writeFile(path.join(store.booksDir(), thumb), Buffer.from(meta.thumb));
    }
    const entry = store.addBook({
      id,
      title,
      sourceName: meta.sourceName || '',
      pages: job.pages.length,
      size: buf.length,
      mode,
      asin,
      file,
      mobi,
      thumb,
      createdAt: Date.now(),
    });
    return publicBook(entry);
  });

  // Biblioteca
  ipcMain.handle('library:list', () => store.listBooks().map(publicBook));
  ipcMain.handle('library:remove', (_e, id) => store.removeBook(id));
  ipcMain.handle('library:reveal', (_e, id) => {
    const b = store.getBook(id);
    if (b) shell.showItemInFolder(store.bookPath(b));
    return !!b;
  });
  ipcMain.handle('library:export', async (_e, id) => {
    const b = store.getBook(id);
    if (!b) throw new Error('Arquivo não encontrado.');
    const r = await dialog.showSaveDialog(win, {
      title: 'Salvar EPUB',
      defaultPath: path.join(app.getPath('documents'), `${b.title.replace(/[\\/:*?"<>|]/g, ' ')}.epub`),
      filters: [{ name: 'EPUB', extensions: ['epub'] }],
    });
    if (r.canceled || !r.filePath) return null;
    await fsp.copyFile(store.bookPath(b), r.filePath);
    return r.filePath;
  });

  // Kindle via USB
  ipcMain.handle('kindle:status', () => kindle.status());
  ipcMain.handle('kindle:eject', (_e, documentsDir) => kindle.eject(documentsDir));
  ipcMain.handle('kindle:send', async (_e, bookId, documentsDir) => {
    const b = store.getBook(bookId);
    if (!b) throw new Error('Arquivo não encontrado.');
    return kindle.sendToKindle({
      mobiPath: store.mobiPath(b),
      title: b.title,
      documentsDir,
      asin: b.asin,
      thumbPath: store.thumbPath(b),
    });
  });

  // E-mail
  ipcMain.handle('settings:get', () => store.getSettingsPublic());
  ipcMain.handle('settings:set', (_e, s) => store.saveSettings(s || {}));
  ipcMain.handle('mail:test', () => mailer.testConnection(store.getSettingsRaw(), store.getPassword()));
  ipcMain.handle('mail:send', async (_e, bookId) => {
    const b = store.getBook(bookId);
    if (!b) throw new Error('Arquivo não encontrado.');
    await mailer.sendBook(store.getSettingsRaw(), store.getPassword(), {
      filePath: store.bookPath(b),
      fileName: `${b.title.replace(/[\\/:*?"<>|]/g, ' ').trim() || 'livro'}.epub`,
      title: b.title,
    });
    return true;
  });

  // Atualizações
  ipcMain.handle('update:check', () => checkForUpdate());
  ipcMain.handle('update:download', (_e, url) => {
    if (/^https:\/\/github\.com\//.test(url)) shell.openExternal(url);
  });

  ipcMain.handle('open:external', (_e, url) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
  });
}

// O app se chamava "Leia-se": traz os arquivos convertidos e as configurações da pasta antiga.
function migrateFromOldName() {
  const oldDir = path.join(app.getPath('appData'), 'Leia-se');
  const newDir = app.getPath('userData');
  if (!fs.existsSync(path.join(oldDir, 'library.json')) || fs.existsSync(path.join(newDir, 'library.json'))) return;
  try {
    fs.mkdirSync(newDir, { recursive: true });
    for (const name of ['books', 'library.json', 'settings.json']) {
      const src = path.join(oldDir, name);
      if (fs.existsSync(src)) fs.cpSync(src, path.join(newDir, name), { recursive: true });
    }
  } catch (e) {
    console.error('Falha ao migrar dados do Leia-se:', e);
  }
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  migrateFromOldName();
  store.ensure();
  registerAppProtocol();
  registerIpc();
  createWindow();
  // gancho opcional só para testes automatizados em desenvolvimento
  if (!app.isPackaged && process.env.FOLIUM_DEV_HOOK) require(process.env.FOLIUM_DEV_HOOK)(win, app);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
