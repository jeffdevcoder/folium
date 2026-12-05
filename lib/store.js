// Persistência local (sem login): fica na pasta de dados do app até a desinstalação.
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const root = () => app.getPath('userData');
const booksDir = () => path.join(root(), 'books');
const libFile = () => path.join(root(), 'library.json');
const settingsFile = () => path.join(root(), 'settings.json');

function ensure() {
  fs.mkdirSync(booksDir(), { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// ---------- Biblioteca ----------
function listBooks() {
  const items = readJson(libFile(), []);
  // remove entradas cujo arquivo sumiu
  const alive = items.filter((b) => fs.existsSync(bookPath(b)));
  if (alive.length !== items.length) writeJson(libFile(), alive);
  return alive.sort((a, b) => b.createdAt - a.createdAt);
}

function bookPath(b) {
  return path.join(booksDir(), b.file);
}

function mobiPath(b) {
  return b.mobi ? path.join(booksDir(), b.mobi) : null;
}

function thumbPath(b) {
  return b.thumb ? path.join(booksDir(), b.thumb) : null;
}

function getBook(id) {
  return listBooks().find((b) => b.id === id) || null;
}

function addBook(entry) {
  const items = readJson(libFile(), []);
  items.push(entry);
  writeJson(libFile(), items);
  return entry;
}

function removeBook(id) {
  const items = readJson(libFile(), []);
  const b = items.find((x) => x.id === id);
  if (!b) return false;
  for (const p of [bookPath(b), mobiPath(b), thumbPath(b)]) {
    if (p) fs.rmSync(p, { force: true });
  }
  writeJson(
    libFile(),
    items.filter((x) => x.id !== id)
  );
  return true;
}

// ---------- Configurações (e-mail) ----------
const DEFAULT_SETTINGS = {
  kindleEmail: '',
  fromEmail: '',
  smtpHost: 'smtp.gmail.com',
  smtpPort: 465,
  smtpSecure: true,
  smtpUser: '',
  smtpPass: null, // { enc: bool, value: base64 }
};

function getSettingsRaw() {
  return { ...DEFAULT_SETTINGS, ...readJson(settingsFile(), {}) };
}

function getSettingsPublic() {
  const s = getSettingsRaw();
  const { smtpPass, ...rest } = s;
  // a senha precisa ser legível (ex.: depois de renomear o app, o cofre do sistema muda)
  return { ...rest, hasPassword: !!smtpPass && !!getPassword() };
}

function getPassword() {
  const p = getSettingsRaw().smtpPass;
  if (!p) return '';
  const buf = Buffer.from(p.value, 'base64');
  if (p.enc) {
    try {
      return safeStorage.decryptString(buf);
    } catch {
      return '';
    }
  }
  return buf.toString('utf8');
}

function saveSettings(input) {
  const cur = getSettingsRaw();
  const next = { ...cur };
  for (const k of ['kindleEmail', 'fromEmail', 'smtpHost', 'smtpUser']) {
    if (typeof input[k] === 'string') next[k] = input[k].trim();
  }
  if (input.smtpPort != null) next.smtpPort = Number(input.smtpPort) || 465;
  if (input.smtpSecure != null) next.smtpSecure = !!input.smtpSecure;
  if (typeof input.smtpPass === 'string' && input.smtpPass.length) {
    const enc = safeStorage.isEncryptionAvailable();
    next.smtpPass = {
      enc,
      value: (enc ? safeStorage.encryptString(input.smtpPass) : Buffer.from(input.smtpPass, 'utf8')).toString('base64'),
    };
  }
  writeJson(settingsFile(), next);
  return getSettingsPublic();
}

module.exports = {
  ensure,
  booksDir,
  bookPath,
  mobiPath,
  thumbPath,
  listBooks,
  getBook,
  addBook,
  removeBook,
  getSettingsRaw,
  getSettingsPublic,
  getPassword,
  saveSettings,
};
