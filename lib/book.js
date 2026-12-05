// Junta as páginas convertidas e gera o EPUB (e-mail/cópia) e o MOBI (cabo USB).
const { buildEpub } = require('./epub');
const { buildMobi, asciiHtml } = require('./mobi');
const crypto = require('crypto');
const { jpegInfo } = require('./jpeg');

const ENDS_SENTENCE = /[.!?:;…"”»’)\]]$/;

function joinText(a, b) {
  if (/[-­‐]$/.test(a) && /^\p{Ll}/u.test(b)) return a.replace(/[-­‐]$/, '') + b;
  return /\s$/.test(a) ? a + b : `${a} ${b}`;
}

/**
 * pages: { kind: 'image', data, width, height, kindle } | { kind: 'text', blocks: [{t, text, indent}] }
 * Retorna o fluxo do modo texto e a lista de imagens, emendando parágrafos que
 * continuam de uma página para a outra.
 */
function buildFlow(pages) {
  const flow = [];
  const images = [];
  let lastText = null; // último bloco de texto, se nada (imagem) veio depois dele
  pages.forEach((pg, i) => {
    flow.push({ t: 'page', n: i + 1 });
    if (pg.kind === 'image') {
      images.push(pg);
      flow.push({ t: 'img', idx: images.length - 1 });
      lastText = null;
      return;
    }
    pg.blocks.forEach((b, j) => {
      if (
        j === 0 &&
        b.t === 'p' &&
        !b.indent &&
        lastText &&
        lastText.t === 'p' &&
        !ENDS_SENTENCE.test(lastText.text)
      ) {
        lastText.text = joinText(lastText.text, b.text); // continuação da página anterior
        return;
      }
      const item = { t: b.t, text: b.text };
      flow.push(item);
      lastText = item;
    });
  });
  return { flow, images };
}

const rec = (n) => String(n).padStart(5, '0');

async function buildBook({ mode, title, pages, cover }) {
  if (!pages.length) throw new Error('Nenhuma página convertida.');
  const customCover = !!cover?.custom;
  // identificador do livro: o Kindle usa para achar a capa em system/thumbnails
  const asin = crypto.randomUUID();

  if (mode === 'fixed') {
    const epub = await buildEpub({ mode, title, cover, pages });
    // MOBI de layout fixo, testado no Kindle: cada página é uma imagem solta seguida de quebra
    // de página. Envolver a imagem num bloco (<div>/<p>) faz o Kindle criar páginas em branco.
    const imgs = pages.map((p) => p.kindle);
    const offset = customCover ? 1 : 0; // a capa personalizada é a imagem 1, fora do texto
    const body = imgs.map((_, i) => `<img recindex="${rec(i + 1 + offset)}" />`).join('<mbp:pagebreak />');
    const dims = imgs.map((d) => jpegInfo(d));
    const kindle = buildMobi({
      title,
      bodyHtml: body,
      images: customCover ? [cover.kindle, ...imgs] : imgs,
      coverIndex: 0,
      asin,
      fixedLayout: { width: Math.max(...dims.map((d) => d.width)), height: Math.max(...dims.map((d) => d.height)) },
    });
    return { epub, kindle, kindleExt: 'mobi', asin };
  }

  const { flow, images } = buildFlow(pages);
  const epub = await buildEpub({ mode, title, cover, flow, images });

  // MOBI: registro 1 = capa, depois as imagens na ordem do fluxo
  const parts = [];
  let first = true;
  for (const it of flow) {
    if (it.t === 'page') continue;
    if (it.t === 'img') {
      parts.push(`<p align="center"><img recindex="${rec(it.idx + 2)}" /></p>`);
      first = true;
    } else if (it.t === 'h2' || it.t === 'h3') {
      parts.push(`<${it.t}>${asciiHtml(it.text)}</${it.t}>`);
      first = true;
    } else {
      parts.push(first ? `<p width="0">${asciiHtml(it.text)}</p>` : `<p>${asciiHtml(it.text)}</p>`);
      first = false;
    }
  }
  const kindle = buildMobi({
    title,
    bodyHtml: parts.join(''),
    images: [cover.kindle, ...images.map((im) => im.kindle)],
    coverIndex: 0,
    asin,
  });
  return { epub, kindle, kindleExt: 'mobi', asin };
}

module.exports = { buildBook, buildFlow, joinText };
