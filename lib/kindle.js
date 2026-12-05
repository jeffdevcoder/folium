// Detecção do Kindle conectado via USB e envio do arquivo MOBI.
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const AMAZON_VENDOR_ID = '1949'; // Lab126 (Amazon)

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const listDirs = (p) => {
  try {
    return fs
      .readdirSync(p, { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink())
      .map((d) => path.join(p, d.name));
  } catch {
    return [];
  }
};

const readText = (p) => {
  try {
    return fs.readFileSync(p, 'utf8').trim();
  } catch {
    return '';
  }
};

const run = (bin, args, timeout = 20000) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { timeout }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim()));
      else resolve(String(stdout));
    });
  });

// Um Kindle em modo de unidade USB tem as pastas "documents" e "system" na raiz.
function looksLikeKindle(root, { requireSystem = true } = {}) {
  const docs = path.join(root, 'documents');
  if (!isDir(docs)) return null;
  const named = /kindle/i.test(path.basename(root));
  if (requireSystem && !named && !isDir(path.join(root, 'system'))) return null;
  return docs;
}

// ---------------- Linux: presença no USB + montagem automática ----------------
function linuxUsbKindlePresent() {
  for (const d of listDirs('/sys/bus/usb/devices')) {
    if (readText(path.join(d, 'idVendor')) === AMAZON_VENDOR_ID) return true;
  }
  return false;
}

function mountedDevices() {
  const out = new Map(); // /dev/sdX -> ponto de montagem
  for (const line of readText('/proc/mounts').split('\n')) {
    const [dev, mnt] = line.split(' ');
    if (dev && dev.startsWith('/dev/')) out.set(dev, mnt.replace(/\\040/g, ' '));
  }
  return out;
}

// Discos cujo fabricante é "Kindle": retorna o dispositivo a montar e se há mídia acessível.
function linuxKindleDisks() {
  const disks = [];
  for (const blk of listDirs('/sys/block')) {
    const name = path.basename(blk);
    if (!/^sd[a-z]+$/.test(name)) continue;
    if (!/kindle|amazon/i.test(readText(path.join(blk, 'device', 'vendor')))) continue;
    const size = Number(readText(path.join(blk, 'size'))) || 0;
    const part = listDirs(blk)
      .map((p) => path.basename(p))
      .find((p) => p.startsWith(name));
    disks.push({ dev: `/dev/${part || name}`, hasMedia: size > 0 });
  }
  return disks;
}

const mountAttempts = new Map(); // dev -> timestamp da última tentativa
async function linuxAutoMount() {
  const mounted = mountedDevices();
  for (const d of linuxKindleDisks()) {
    if (!d.hasMedia || mounted.has(d.dev)) continue;
    const last = mountAttempts.get(d.dev) || 0;
    if (Date.now() - last < 8000) continue;
    mountAttempts.set(d.dev, Date.now());
    try {
      await run('udisksctl', ['mount', '-b', d.dev, '--no-user-interaction']);
    } catch {
      /* o sistema pode montar sozinho logo em seguida; tentamos de novo depois */
    }
  }
}

function candidatesLinux() {
  const user = os.userInfo().username;
  const bases = [`/media/${user}`, `/run/media/${user}`, '/media', '/mnt'];
  const out = [];
  for (const b of bases) for (const d of listDirs(b)) out.push({ root: d, type: 'usb' });

  // Kindles que usam MTP aparecem montados via gvfs no GNOME/KDE.
  const gvfs = `/run/user/${process.getuid ? process.getuid() : 1000}/gvfs`;
  for (const dev of listDirs(gvfs)) {
    const name = path.basename(dev);
    if (!/^mtp:/i.test(name) || !/kindle|amazon/i.test(name)) continue;
    for (const storage of listDirs(dev)) out.push({ root: storage, type: 'mtp', relaxed: true });
  }
  return out;
}

// ---------------- macOS / Windows ----------------
function candidatesMac() {
  return listDirs('/Volumes').map((root) => ({ root, type: 'usb' }));
}

function candidatesWin() {
  const out = [];
  for (const L of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = `${L}:\\`;
    if (fs.existsSync(root)) out.push({ root, type: 'usb' });
  }
  return out;
}

function findMounted() {
  const cands =
    process.platform === 'win32' ? candidatesWin() : process.platform === 'darwin' ? candidatesMac() : candidatesLinux();
  const seen = new Set();
  const found = [];
  for (const c of cands) {
    const docs = looksLikeKindle(c.root, { requireSystem: !c.relaxed });
    if (!docs || seen.has(docs)) continue;
    seen.add(docs);
    const label = c.type === 'mtp' ? 'Kindle' : path.basename(c.root.replace(/[\\/]+$/, '')) || 'Kindle';
    found.push({ id: docs, label, root: c.root, documentsDir: docs, type: c.type });
  }
  return found;
}

/**
 * Estado do Kindle:
 *  - devices: Kindles prontos para receber arquivos
 *  - attached: há um Kindle no USB, mas o armazenamento não está acessível (precisa reconectar/desbloquear)
 */
async function status() {
  if (process.platform === 'linux') await linuxAutoMount();
  const devices = findMounted();
  let attached = false;
  if (!devices.length && process.platform === 'linux') attached = linuxUsbKindlePresent();
  return { devices, attached };
}

// ---------------- Envio ----------------
const safeName = (s) =>
  String(s)
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'livro';

async function copyRobust(src, dest) {
  try {
    await fsp.copyFile(src, dest);
  } catch {
    // alguns sistemas de arquivos MTP/FUSE não suportam copyFile
    await fsp.writeFile(dest, await fsp.readFile(src));
  }
}

async function sendToKindle({ mobiPath, title, documentsDir, asin, thumbPath }) {
  if (!isDir(documentsDir)) throw new Error('O Kindle foi desconectado. Conecte-o novamente.');
  if (!mobiPath || !fs.existsSync(mobiPath)) {
    throw new Error('Este arquivo foi convertido numa versão antiga do app. Converta o PDF novamente para enviar via USB.');
  }
  const dest = path.join(documentsDir, `${safeName(title)}${path.extname(mobiPath) || '.mobi'}`);
  await copyRobust(mobiPath, dest);
  // capa: o Kindle procura a miniatura de livros copiados pelo cabo em system/thumbnails,
  // pelo identificador gravado no livro (o mesmo método do Calibre)
  const thumbs = path.join(path.dirname(documentsDir), 'system', 'thumbnails');
  if (asin && thumbPath && fs.existsSync(thumbPath) && isDir(thumbs)) {
    try {
      await copyRobust(thumbPath, path.join(thumbs, `thumbnail_${asin}_EBOK_portrait.jpg`));
    } catch {
      /* sem a miniatura o livro funciona; só a capa não aparece */
    }
  }
  return { ok: true, dest };
}

// Ejeta o Kindle com segurança (Linux: desmonta e desliga a porta USB).
async function eject(documentsDir) {
  const root = path.dirname(documentsDir);
  if (process.platform === 'linux') {
    const dev = [...mountedDevices()].find(([, mnt]) => mnt === root)?.[0];
    if (!dev) return false;
    await run('udisksctl', ['unmount', '-b', dev, '--no-user-interaction']);
    try {
      await run('udisksctl', ['power-off', '-b', dev.replace(/\d+$/, ''), '--no-user-interaction']);
    } catch {}
    return true;
  }
  if (process.platform === 'darwin') {
    await run('diskutil', ['eject', root]);
    return true;
  }
  return false; // Windows: o usuário ejeta pela bandeja do sistema
}

module.exports = { status, sendToKindle, eject };
