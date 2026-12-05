// Gera um arquivo MOBI (Mobipocket/KF7) em que cada página é uma imagem.
// É o formato que o Kindle lê diretamente quando o arquivo é copiado pelo cabo USB.
const crypto = require('crypto');

const TEXT_RECORD_SIZE = 4096;

// HTML apenas com ASCII (acentos viram entidades) para não quebrar caracteres entre registros.
const asciiHtml = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[^\x20-\x7e]/g, (c) => `&#${c.codePointAt(0)};`);

const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n >>> 0);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const pad4 = (len) => (4 - (len % 4)) % 4;

function exthRecord(type, data) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  return Buffer.concat([u32(type), u32(body.length + 8), body]);
}

function buildExth({ author, title, lang, coverIndex, asin, fixedLayout }) {
  const extra = [];
  if (asin) extra.push(exthRecord(113, asin), exthRecord(504, asin)); // identificador do livro (como o Calibre faz)
  if (fixedLayout) {
    // marcações de layout fixo (quadrinhos/mangá), as mesmas que o KindleGen grava
    extra.push(
      exthRecord(122, 'true'),
      exthRecord(525, 'horizontal-lr'),
      exthRecord(527, 'portrait'),
      exthRecord(536, `${fixedLayout.width}x${fixedLayout.height}`)
    );
  }
  const recs = [
    ...extra,
    exthRecord(100, author),
    exthRecord(503, title),
    exthRecord(524, lang),
    exthRecord(501, 'EBOK'),
    exthRecord(201, u32(coverIndex)), // capa
    exthRecord(202, u32(coverIndex)), // miniatura
    exthRecord(203, u32(0)), // a capa não é "falsa"
  ];
  const body = Buffer.concat(recs);
  const len = 12 + body.length;
  return Buffer.concat([Buffer.from('EXTH'), u32(len), u32(recs.length), body, Buffer.alloc(pad4(len))]);
}

function buildRecord0({ title, author, lang, coverIndex, asin, fixedLayout, textLength, textRecordCount, firstImage, lastContent, flisIdx, fcisIdx }) {
  const palmdoc = Buffer.concat([
    u16(1), // sem compressão
    u16(0),
    u32(textLength),
    u16(textRecordCount),
    u16(TEXT_RECORD_SIZE),
    u16(0), // sem criptografia
    u16(0),
  ]);

  const exth = buildExth({ author, title, lang, coverIndex, asin, fixedLayout });
  const titleBuf = Buffer.from(title, 'utf8');
  const MOBI_HEADER_LEN = 232;
  const fullNameOffset = 16 + MOBI_HEADER_LEN + exth.length;

  const h = Buffer.alloc(MOBI_HEADER_LEN, 0);
  h.write('MOBI', 0, 'ascii');
  h.writeUInt32BE(MOBI_HEADER_LEN, 4);
  h.writeUInt32BE(2, 8); // tipo: livro
  h.writeUInt32BE(65001, 12); // UTF-8
  h.writeUInt32BE(crypto.randomBytes(4).readUInt32BE(0), 16);
  h.writeUInt32BE(6, 20); // versão do arquivo
  for (let off = 24; off <= 60; off += 4) h.writeUInt32BE(0xffffffff, off); // índices inexistentes
  h.writeUInt32BE(firstImage, 64); // primeiro registro que não é texto
  h.writeUInt32BE(fullNameOffset, 68);
  h.writeUInt32BE(titleBuf.length, 72);
  h.writeUInt32BE(lang.startsWith('pt') ? 0x0416 : 0x0409, 76);
  h.writeUInt32BE(6, 88); // versão mínima do leitor
  h.writeUInt32BE(firstImage, 92);
  h.writeUInt32BE(0x40, 112); // tem EXTH
  h.writeUInt32BE(0xffffffff, 148);
  h.writeUInt32BE(0xffffffff, 152); // sem DRM
  h.writeUInt16BE(1, 176); // primeiro registro de conteúdo
  h.writeUInt16BE(lastContent, 178);
  h.writeUInt32BE(1, 180);
  h.writeUInt32BE(fcisIdx, 184);
  h.writeUInt32BE(1, 188);
  h.writeUInt32BE(flisIdx, 192);
  h.writeUInt32BE(1, 196);
  h.writeUInt32BE(0xffffffff, 208);
  h.writeUInt32BE(0xffffffff, 216);
  h.writeUInt32BE(0xffffffff, 220);
  h.writeUInt32BE(0, 224); // sem bytes extras no fim dos registros de texto
  h.writeUInt32BE(0xffffffff, 228); // sem INDX

  const nameBlock = Buffer.concat([titleBuf, Buffer.alloc(2)]);
  return Buffer.concat([palmdoc, h, exth, nameBlock, Buffer.alloc(pad4(nameBlock.length))]);
}

const FLIS = Buffer.from(
  '464c4953000000080041000000000000ffffffff000100030000000300000001ffffffff',
  'hex'
);
const fcis = (textLength) =>
  Buffer.concat([
    Buffer.from('4643495300000014000000100000000100000000', 'hex'),
    u32(textLength),
    Buffer.from('0000000000000020000000080001000100000000', 'hex'),
  ]);
const EOF = Buffer.from('e98e0d0a', 'hex');

function palmDb(name, records) {
  const headerLen = 78 + records.length * 8 + 2;
  const now = Math.floor(Date.now() / 1000);
  const h = Buffer.alloc(78, 0);
  h.write(name.slice(0, 31), 0, 'ascii');
  h.writeUInt32BE(now, 36);
  h.writeUInt32BE(now, 40);
  h.write('BOOK', 60, 'ascii');
  h.write('MOBI', 64, 'ascii');
  h.writeUInt32BE(records.length * 2 - 1, 68);
  h.writeUInt16BE(records.length, 76);

  const list = Buffer.alloc(records.length * 8 + 2, 0);
  let offset = headerLen;
  records.forEach((r, i) => {
    list.writeUInt32BE(offset, i * 8);
    list.writeUInt32BE((i * 2) & 0x00ffffff, i * 8 + 4); // atributos = 0, id único
    offset += r.length;
  });
  return Buffer.concat([h, list, ...records]);
}

/**
 * @param {object} o
 * @param {string} o.title
 * @param {string} o.bodyHtml    conteúdo do <body> só com ASCII (use asciiHtml no texto);
 *                               imagens referenciadas por <img recindex="00001" /> (1 = primeira de `images`)
 * @param {(Buffer|Uint8Array)[]} o.images  JPEGs (idealmente até 127 KB cada)
 * @param {number} [o.coverIndex]  posição da capa em `images` (0 = primeira)
 * @returns {Buffer}
 */
function buildMobi({ title, author = 'Folium', lang = 'pt', bodyHtml, images, coverIndex = 0, asin, fixedLayout }) {
  if (!images || !images.length) throw new Error('O MOBI precisa de pelo menos uma imagem (a capa).');
  const html = `<html><head><guide></guide></head><body>${bodyHtml}</body></html>`;
  if (/[^\x00-\x7f]/.test(html)) throw new Error('HTML do MOBI deve conter apenas ASCII.');
  const text = Buffer.from(html, 'ascii');

  const textRecs = [];
  for (let i = 0; i < text.length; i += TEXT_RECORD_SIZE) textRecs.push(text.subarray(i, i + TEXT_RECORD_SIZE));

  const firstImage = 1 + textRecs.length;
  const imageRecs = images.map((d) => Buffer.from(d));
  const lastContent = firstImage + imageRecs.length - 1;
  const flisIdx = lastContent + 1;
  const fcisIdx = flisIdx + 1;

  const record0 = buildRecord0({
    title,
    author,
    lang,
    coverIndex,
    asin,
    fixedLayout,
    textLength: text.length,
    textRecordCount: textRecs.length,
    firstImage,
    lastContent,
    flisIdx,
    fcisIdx,
  });

  const dbName =
    String(title)
      .normalize('NFD')
      .replace(/[^\x20-\x7e]/g, '')
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 31) || 'Folium';

  return palmDb(dbName, [record0, ...textRecs, ...imageRecs, FLIS, fcis(text.length), EOF]);
}

module.exports = { buildMobi, asciiHtml };
