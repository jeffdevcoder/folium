// Monta o EPUB 3 em dois modos:
//  - "fixed":  layout fixo, cada página do PDF é uma página do EPUB (imagem sem margens)
//  - "reflow": texto ajustável (a letra pode ser aumentada), com marcadores de página do PDF
const JSZip = require('jszip');
const crypto = require('crypto');

const esc = (s) =>
  String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const pad = (n) => String(n).padStart(4, '0');

const xhtml = (lang, title, head, body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
<head>
<meta charset="UTF-8"/>
<title>${esc(title)}</title>
${head}
</head>
${body}
</html>`;

const FIXED_CSS = `@page { margin: 0; }
html, body { margin: 0; padding: 0; overflow: hidden; background: #fff; }
img { display: block; margin: 0; padding: 0; border: 0; }
`;

// Sem tamanho de fonte fixo: o leitor (Kindle) controla a letra.
const REFLOW_CSS = `body { margin: 0 2%; line-height: 1.45; }
p { margin: 0; text-indent: 1.4em; text-align: justify; orphans: 2; widows: 2; }
p.first, h2 + p, h3 + p { text-indent: 0; }
h2, h3 { text-indent: 0; text-align: left; font-weight: bold; line-height: 1.25; page-break-after: avoid; }
h2 { font-size: 1.45em; margin: 1.6em 0 0.8em; }
h3 { font-size: 1.18em; margin: 1.3em 0 0.6em; }
div.fig { text-align: center; text-indent: 0; margin: 0.8em 0; page-break-inside: avoid; }
div.fig img { max-width: 100%; height: auto; }
span.pg { display: inline; }
div.cover { margin: 0; padding: 0; text-align: center; page-break-after: always; }
div.cover img { max-width: 100%; max-height: 100%; height: auto; }
`;

function fixedPage(n, p, lang, imgHref) {
  const { width: w, height: h } = p;
  return xhtml(
    lang,
    `Página ${n}`,
    `<meta name="viewport" content="width=${w}, height=${h}"/>\n<link rel="stylesheet" type="text/css" href="../style.css"/>`,
    `<body style="width:${w}px;height:${h}px;">
<div><img src="${imgHref}" alt="Página ${n}" width="${w}" height="${h}" style="width:${w}px;height:${h}px;"/></div>
</body>`
  );
}

/**
 * @param {object} o
 * @param {'fixed'|'reflow'} o.mode
 * @param {string} o.title
 * @param {{data: Buffer, width: number, height: number, custom: boolean}} o.cover
 * @param {{data: Buffer, width: number, height: number}[]} [o.pages]   modo fixed
 * @param {object[]} [o.flow]    modo reflow: {t:'page',n} | {t:'p'|'h2'|'h3',text} | {t:'img',idx}
 * @param {{data: Buffer, width: number, height: number}[]} [o.images] modo reflow
 */
async function buildEpub({ mode, title, author = 'Folium', lang = 'pt-BR', cover, pages = [], flow = [], images = [] }) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  const uid = crypto.randomUUID();
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const manifest = [];
  const spine = [];
  const toc = []; // {href, label}
  const pageList = []; // {href, n}
  let coverId = null;

  // ---- capa
  const fixedCoverFromPage = mode === 'fixed' && !cover?.custom;
  if (!fixedCoverFromPage && cover) {
    zip.file('OEBPS/images/cover.jpg', cover.data, { compression: 'STORE', binary: true });
    manifest.push('<item id="cover-img" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>');
    coverId = 'cover-img';
    if (cover.custom) {
      const body =
        mode === 'fixed'
          ? `<body style="width:${cover.width}px;height:${cover.height}px;"><div><img src="../images/cover.jpg" alt="Capa" width="${cover.width}" height="${cover.height}" style="width:${cover.width}px;height:${cover.height}px;"/></div></body>`
          : `<body><div class="cover"><img src="../images/cover.jpg" alt="Capa"/></div></body>`;
      const head =
        mode === 'fixed'
          ? `<meta name="viewport" content="width=${cover.width}, height=${cover.height}"/>\n<link rel="stylesheet" type="text/css" href="../style.css"/>`
          : `<link rel="stylesheet" type="text/css" href="../style.css"/>`;
      zip.file('OEBPS/text/cover.xhtml', xhtml(lang, 'Capa', head, body));
      manifest.push('<item id="cover" href="text/cover.xhtml" media-type="application/xhtml+xml"/>');
      spine.push('<itemref idref="cover"/>');
      toc.push({ href: 'text/cover.xhtml', label: 'Capa' });
    }
  }

  if (mode === 'fixed') {
    zip.file('OEBPS/style.css', FIXED_CSS);
    pages.forEach((p, idx) => {
      const n = idx + 1;
      const id = pad(n);
      zip.file(`OEBPS/images/p${id}.jpg`, p.data, { compression: 'STORE', binary: true });
      zip.file(`OEBPS/text/p${id}.xhtml`, fixedPage(n, p, lang, `../images/p${id}.jpg`));
      const coverProp = fixedCoverFromPage && n === 1 ? ' properties="cover-image"' : '';
      manifest.push(
        `<item id="img-${id}" href="images/p${id}.jpg" media-type="image/jpeg"${coverProp}/>`,
        `<item id="p-${id}" href="text/p${id}.xhtml" media-type="application/xhtml+xml"/>`
      );
      if (coverProp) coverId = `img-${id}`;
      spine.push(`<itemref idref="p-${id}"/>`);
      pageList.push({ href: `text/p${id}.xhtml`, n });
    });
    toc.push({ href: 'text/p0001.xhtml', label: 'Início' });
  } else {
    zip.file('OEBPS/style.css', REFLOW_CSS);
    images.forEach((img, i) => {
      zip.file(`OEBPS/images/i${pad(i + 1)}.jpg`, img.data, { compression: 'STORE', binary: true });
      manifest.push(`<item id="i-${pad(i + 1)}" href="images/i${pad(i + 1)}.jpg" media-type="image/jpeg"/>`);
    });

    // divide o texto em arquivos de ~120 KB, sempre começando num marcador de página
    const chunks = [];
    let cur = [];
    let size = 0;
    for (const it of flow) {
      if (it.t === 'page' && size > 120000) {
        chunks.push(cur);
        cur = [];
        size = 0;
      }
      cur.push(it);
      size += it.text ? it.text.length + 20 : 60;
    }
    if (cur.length) chunks.push(cur);

    let hid = 0;
    chunks.forEach((items, ci) => {
      const name = `c${pad(ci + 1)}.xhtml`;
      const parts = [];
      let afterBreak = true;
      for (const it of items) {
        if (it.t === 'page') {
          parts.push(`<span class="pg" epub:type="pagebreak" role="doc-pagebreak" id="pg${it.n}" title="${it.n}"></span>`);
          pageList.push({ href: `text/${name}#pg${it.n}`, n: it.n });
        } else if (it.t === 'img') {
          const im = images[it.idx];
          parts.push(`<div class="fig"><img src="../images/i${pad(it.idx + 1)}.jpg" alt="" width="${im.width}" height="${im.height}"/></div>`);
          afterBreak = true;
        } else if (it.t === 'h2' || it.t === 'h3') {
          const id = `h${++hid}`;
          parts.push(`<${it.t} id="${id}">${esc(it.text)}</${it.t}>`);
          if (toc.length < 400) toc.push({ href: `text/${name}#${id}`, label: it.text.slice(0, 120), level: it.t });
          afterBreak = false;
        } else {
          parts.push(`<p${afterBreak ? ' class="first"' : ''}>${esc(it.text)}</p>`);
          afterBreak = false;
        }
      }
      zip.file(
        `OEBPS/text/${name}`,
        xhtml(lang, title, '<link rel="stylesheet" type="text/css" href="../style.css"/>', `<body>\n${parts.join('\n')}\n</body>`)
      );
      manifest.push(`<item id="c-${pad(ci + 1)}" href="text/${name}" media-type="application/xhtml+xml"/>`);
      spine.push(`<itemref idref="c-${pad(ci + 1)}"/>`);
    });
    if (!toc.some((t) => t.label !== 'Capa')) toc.push({ href: 'text/c0001.xhtml', label: 'Início' });
  }

  const fixedMeta =
    mode === 'fixed'
      ? `<meta property="rendition:layout">pre-paginated</meta>
    <meta property="rendition:orientation">auto</meta>
    <meta property="rendition:spread">none</meta>
    <meta name="fixed-layout" content="true"/>
    <meta name="original-resolution" content="${pages[0].width}x${pages[0].height}"/>`
      : '';

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${lang}" prefix="rendition: http://www.idpf.org/vocab/rendition/#">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:${uid}</dc:identifier>
    <dc:title>${esc(title)}</dc:title>
    <dc:creator>${esc(author)}</dc:creator>
    <dc:language>${lang}</dc:language>
    <meta property="dcterms:modified">${modified}</meta>
    ${coverId ? `<meta name="cover" content="${coverId}"/>` : ''}
    ${fixedMeta}
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
    ${manifest.join('\n    ')}
  </manifest>
  <spine toc="ncx">
    ${spine.join('\n    ')}
  </spine>
</package>`
  );

  zip.file(
    'OEBPS/nav.xhtml',
    xhtml(
      lang,
      title,
      '',
      `<body>
<nav epub:type="toc" id="toc"><h1>${esc(title)}</h1><ol>
${toc.map((t) => `<li><a href="${t.href}">${esc(t.label)}</a></li>`).join('\n')}
</ol></nav>
<nav epub:type="page-list" id="page-list" hidden="hidden"><ol>
${pageList.map((p) => `<li><a href="${p.href}">${p.n}</a></li>`).join('\n')}
</ol></nav>
</body>`
    )
  );

  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="urn:uuid:${uid}"/><meta name="dtb:depth" content="1"/><meta name="dtb:totalPageCount" content="${pageList.length}"/><meta name="dtb:maxPageNumber" content="${pageList.length}"/></head>
<docTitle><text>${esc(title)}</text></docTitle>
<navMap>
${toc.map((t, i) => `<navPoint id="np-${i + 1}" playOrder="${i + 1}"><navLabel><text>${esc(t.label)}</text></navLabel><content src="${t.href}"/></navPoint>`).join('\n')}
</navMap>
</ncx>`
  );

  return zip.generateAsync({
    type: 'nodebuffer',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

module.exports = { buildEpub, esc };
