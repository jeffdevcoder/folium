// Motor de conversão: análise do PDF, corte de margens, imagens otimizadas para e-ink
// e extração de texto com reconstrução de parágrafos (modo "Texto ajustável").
import * as pdfjsLib from '../node_modules/pdfjs-dist/build/pdf.mjs';

const { OPS } = pdfjsLib;

// Tela dos Kindles atuais (Paperwhite 2021+, Oasis): 1264×1680, 300 ppi.
export const KINDLE_W = 1264;
export const KINDLE_H = 1680;
const KINDLE_MAX_BYTES = 127 * 1024; // limite seguro por imagem no formato MOBI

// ---------------------------------------------------------------- canvas
export async function renderToCanvas(page, scale) {
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.floor(vp.width));
  c.height = Math.max(1, Math.floor(vp.height));
  const ctx = c.getContext('2d', { alpha: false, willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return c;
}

export async function canvasToJpeg(canvas, quality) {
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
  return new Uint8Array(await blob.arrayBuffer());
}

export const freeCanvas = (c) => {
  c.width = c.height = 0;
};

// Área com conteúdo (tudo que não é fundo branco), em frações da página.
export function contentBox(canvas) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const rows = new Uint32Array(h);
  const cols = new Uint32Array(w);
  for (let y = 0; y < h; y++) {
    let i = y * w * 4;
    for (let x = 0; x < w; x++, i += 4) {
      if (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 < 225) {
        rows[y]++;
        cols[x]++;
      }
    }
  }
  // ignora sujeira isolada (pontos soltos de escaneamento)
  const minRow = Math.max(2, Math.round(w * 0.002));
  const minCol = Math.max(2, Math.round(h * 0.002));
  let y0 = 0, y1 = h - 1, x0 = 0, x1 = w - 1;
  while (y0 < h && rows[y0] < minRow) y0++;
  while (y1 > y0 && rows[y1] < minRow) y1--;
  while (x0 < w && cols[x0] < minCol) x0++;
  while (x1 > x0 && cols[x1] < minCol) x1--;
  if (y0 >= h || x0 >= w) return null; // página em branco
  return { x0: x0 / w, y0: y0 / h, x1: (x1 + 1) / w, y1: (y1 + 1) / h };
}

const union = (a, b) =>
  !a ? b : !b ? a : { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };

const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const percentile = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
};

// ---------------------------------------------------------------- análise do documento
/**
 * Amostra algumas páginas para descobrir as margens típicas (corte uniforme, para a letra
 * não mudar de tamanho de uma página para outra) e o tamanho da fonte do corpo do texto.
 */
export async function analyzeDocument(pdf) {
  const n = pdf.numPages;
  const count = Math.min(n, 14);
  const picks = [...new Set(Array.from({ length: count }, (_, i) => 1 + Math.round((i * (n - 1)) / Math.max(1, count - 1))))];
  const boxes = [];
  const sizes = [];
  let textChars = 0;
  const edgeCount = new Map();
  for (const num of picks) {
    const page = await pdf.getPage(num);
    const vp1 = page.getViewport({ scale: 1 });
    const c = await renderToCanvas(page, 420 / vp1.width);
    const b = contentBox(c);
    freeCanvas(c);
    // a capa e páginas quase vazias não representam o miolo
    if (b && num !== 1 && (b.x1 - b.x0) * (b.y1 - b.y0) > 0.04) boxes.push(b);
    const tc = await page.getTextContent();
    const [, vy0, , vy1] = page.view;
    const seen = new Set();
    for (const l of toLines(tc.items, 10)) {
      const rel = (l.y - vy0) / (vy1 - vy0);
      if ((rel > 1 - EDGE || rel < EDGE) && l.text.length <= 120) seen.add(headerKey(l.text));
    }
    for (const k of seen) if (k) edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const fs = Math.abs(it.transform[3]) || it.height;
      textChars += it.str.length;
      for (let k = 0; k < it.str.length; k += 8) sizes.push(Math.round(fs * 2) / 2);
    }
    page.cleanup();
  }
  const margins = boxes.length
    ? {
        x0: median(boxes.map((b) => b.x0)),
        y0: median(boxes.map((b) => b.y0)),
        x1: median(boxes.map((b) => b.x1)),
        y1: median(boxes.map((b) => b.y1)),
      }
    : null;
  // fonte do corpo = tamanho mais frequente
  const freq = new Map();
  for (const s of sizes) freq.set(s, (freq.get(s) || 0) + 1);
  let bodyFs = 10;
  let best = 0;
  for (const [s, f] of freq) if (f > best) [bodyFs, best] = [s, f];
  const minRepeat = Math.max(2, Math.ceil(picks.length * 0.25));
  const headers = new Set([...edgeCount].filter(([, c]) => c >= minRepeat).map(([k]) => k));
  return { margins, bodyFs, headers, hasText: textChars / picks.length > 80 };
}

// ---------------------------------------------------------------- imagens da página
/**
 * Renderiza a página sem as margens brancas, com contraste reforçado.
 * Retorna a imagem do EPUB (colorida, na qualidade escolhida) e a do Kindle (tons de cinza),
 * ou null se a página estiver totalmente em branco.
 * kindleMax: tamanho máximo da imagem do Kindle (no modo texto, menor que a tela para caber com as margens).
 */
export async function renderPageImages(page, { width, quality, margins, kindleMax = { w: KINDLE_W, h: KINDLE_H } }) {
  const vp1 = page.getViewport({ scale: 1 });
  const cw = margins ? margins.x1 - margins.x0 : 1;
  const scale = Math.min(width / (vp1.width * Math.max(cw, 0.35)), 6);
  const full = await renderToCanvas(page, scale);

  const pageBox = contentBox(full);
  if (!pageBox) {
    freeCanvas(full); // página em branco: não entra no livro
    return null;
  }
  let box = union(pageBox, margins);
  const pad = 0.018;
  box = {
    x0: Math.max(0, box.x0 - pad),
    y0: Math.max(0, box.y0 - pad * 0.75),
    x1: Math.min(1, box.x1 + pad),
    y1: Math.min(1, box.y1 + pad * 0.75),
  };
  const sx = Math.round(box.x0 * full.width);
  const sy = Math.round(box.y0 * full.height);
  const sw = Math.max(1, Math.round((box.x1 - box.x0) * full.width));
  const sh = Math.max(1, Math.round((box.y1 - box.y0) * full.height));
  const k = Math.min(1, width / sw);

  const out = document.createElement('canvas');
  out.width = Math.round(sw * k);
  out.height = Math.round(sh * k);
  const ctx = out.getContext('2d', { alpha: false });
  ctx.imageSmoothingQuality = 'high';
  ctx.filter = 'contrast(1.12)';
  ctx.drawImage(full, sx, sy, sw, sh, 0, 0, out.width, out.height);
  freeCanvas(full);

  const data = await canvasToJpeg(out, quality);
  const kindle = await fitJpeg(out, { maxW: kindleMax.w, maxH: kindleMax.h, filter: 'grayscale(1) contrast(1.3)' });
  const res = { data, width: out.width, height: out.height, kindle };
  freeCanvas(out);
  return res;
}

/** JPEG que cabe em maxW×maxH e em maxBytes (reduz qualidade e, se preciso, tamanho). */
export async function fitJpeg(src, { maxW, maxH, filter = 'none', maxBytes = KINDLE_MAX_BYTES }) {
  let scale = Math.min(maxW / src.width, maxH / src.height, 1);
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { alpha: false });
  let best = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    c.width = Math.max(1, Math.round(src.width * scale));
    c.height = Math.max(1, Math.round(src.height * scale));
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.filter = filter;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    ctx.filter = 'none';
    for (const q of [0.85, 0.75, 0.65, 0.55, 0.45]) {
      best = await canvasToJpeg(c, q);
      if (best.length <= maxBytes) {
        freeCanvas(c);
        return best;
      }
    }
    scale *= 0.85;
  }
  freeCanvas(c);
  return best;
}

// ---------------------------------------------------------------- texto
/** Decide se a página deve virar imagem mesmo no modo de texto (figuras, tabelas, escaneada). */
export async function pageNeedsImage(page, textChars) {
  if (textChars < 40) return true;
  const ol = await page.getOperatorList();
  let paths = 0;
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i];
    if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageXObjectRepeat) {
      const a = ol.argsArray[i] || [];
      const w = Number(a[1]) || 0;
      const h = Number(a[2]) || 0;
      // ícones e logotipos pequenos não contam
      if (!w || !h || w * h >= 260 * 260) return true;
    } else if (fn === OPS.constructPath) {
      paths++;
    }
  }
  return paths > 140; // muitos traços = gráfico, diagrama ou tabela
}

const LIGATURES = /[ﬀ-ﬆ]/g;
const clean = (s) => s.replace(LIGATURES, (c) => c.normalize('NFKC')).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

export function joinText(a, b) {
  if (/[-­‐]$/.test(a) && /^\p{Ll}/u.test(b)) return a.replace(/[-­‐]$/, '') + b;
  return /\s$/.test(a) ? a + b : `${a} ${b}`;
}

function toLines(items, bodyFs) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (typeof it.str !== 'string') continue;
    const tr = it.transform;
    if (Math.abs(tr[1]) > 0.01 || Math.abs(tr[2]) > 0.01) continue; // texto girado
    const s = clean(it.str);
    if (!s.trim()) {
      if (cur && s.length) cur.space = true;
      continue;
    }
    const fs = Math.abs(tr[3]) || it.height || bodyFs;
    const x = tr[4];
    const y = tr[5];
    const sameLine = cur && Math.abs(y - cur.y) <= Math.max(fs, cur.fs) * 0.5 && x >= cur.xEnd - fs * 0.6;
    if (sameLine) {
      const gap = x - cur.xEnd;
      if ((cur.space || gap > fs * 0.16) && !/\s$/.test(cur.text) && !/^\s/.test(s)) cur.text += ' ';
      cur.text += s;
      cur.xEnd = Math.max(cur.xEnd, x + it.width);
      cur.fsSum += fs * s.length;
      cur.n += s.length;
      cur.space = false;
    } else {
      cur = { text: s, x, xEnd: x + it.width, y, fs, fsSum: fs * s.length, n: s.length, space: false };
      lines.push(cur);
    }
  }
  for (const l of lines) {
    l.fs = l.fsSum / l.n;
    l.text = l.text.replace(/\s+/g, ' ').trim();
  }
  return lines;
}

// cabeçalhos e rodapés se repetem; só o número da página muda
const headerKey = (t) => t.toLowerCase().replace(/(^|\s)[0-9ivxlcdm]+$/i, '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const EDGE = 0.12;

const PAGE_NUMBER = /^\s*(p(á|a)g(ina)?\.?\s*)?([0-9]{1,4}|[ivxlcdm]{1,7})(\s*(de|\/|of)\s*[0-9]+)?\s*$/i;

/**
 * Extrai o texto da página e o organiza em títulos e parágrafos.
 * @returns {{ chars: number, blocks: {t: 'p'|'h2'|'h3', text: string, indent?: boolean}[] }}
 */
export async function extractBlocks(page, bodyFs, headers = new Set()) {
  const [vx0, vy0, vx1, vy1] = page.view;
  const pageH = vy1 - vy0;
  const tc = await page.getTextContent();

  const lines = toLines(tc.items, bodyFs);

  // 2) remove cabeçalhos, rodapés e números de página
  const body = lines.filter((l) => {
    if (!l.text) return false;
    const rel = (l.y - vy0) / pageH;
    if ((rel > 1 - EDGE || rel < EDGE) && headers.has(headerKey(l.text))) return false;
    const edge = rel > 0.93 || rel < 0.07;
    if (PAGE_NUMBER.test(l.text) && (edge || l.text.length <= 4)) return false;
    if (edge && l.text.length <= 70 && l.fs <= bodyFs * 1.1) return false;
    return true;
  });
  const chars = body.reduce((s, l) => s + l.text.length, 0);
  if (!body.length) return { chars: 0, blocks: [] };

  // 3) linhas -> parágrafos
  const bodyLines = body.filter((l) => l.fs < bodyFs * 1.2);
  const left = percentile(bodyLines.map((l) => l.x), 0.15) || vx0;
  const right = percentile(bodyLines.map((l) => l.xEnd), 0.85) || vx1;
  const gaps = [];
  for (let i = 1; i < bodyLines.length; i++) {
    const dy = bodyLines[i - 1].y - bodyLines[i].y;
    if (dy > 0 && dy < bodyFs * 3) gaps.push(dy);
  }
  const lineGap = median(gaps) || bodyFs * 1.25;
  const width = Math.max(right - left, bodyFs * 10);

  const blocks = [];
  let p = null;
  let prev = null;
  let prevHeading = false;
  for (const l of body) {
    const dy = prev ? prev.y - l.y : 0;
    const big = l.fs >= bodyFs * 1.22 && l.text.length <= 160;
    if (big) {
      const last = blocks[blocks.length - 1];
      if (prevHeading && last && Math.abs(prev.fs - l.fs) < 1 && dy > 0 && dy < l.fs * 1.9) {
        last.text = joinText(last.text, l.text);
      } else {
        blocks.push({ t: l.fs >= bodyFs * 1.6 ? 'h2' : 'h3', text: l.text });
      }
      p = null;
      prev = l;
      prevHeading = true;
      continue;
    }
    const offset = l.x - left;
    const indent = offset > bodyFs * 0.8 && offset < width * 0.35;
    const centered = offset >= width * 0.35;
    const prevShort = prev && !prevHeading && prev.xEnd < right - bodyFs * 2.5 && /[.!?:…"”»]$/.test(prev.text);
    const newPara = !p || prevHeading || dy > lineGap * 1.45 || dy < -lineGap * 0.5 || indent || centered || prevShort;
    if (newPara) {
      p = { t: 'p', text: l.text, indent: indent || centered };
      blocks.push(p);
    } else {
      p.text = joinText(p.text, l.text);
    }
    prev = l;
    prevHeading = false;
  }
  return { chars, blocks };
}
