import * as pdfjsLib from '../node_modules/pdfjs-dist/build/pdf.mjs';

// URLs absolutas: o worker do pdf.js resolve caminhos relativos a partir da própria pasta.
const lib = (p) => new URL(`../node_modules/pdfjs-dist/${p}`, import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = lib('build/pdf.worker.mjs');
const PDF_OPTS = {
  cMapUrl: lib('cmaps/'),
  cMapPacked: true,
  standardFontDataUrl: lib('standard_fonts/'),
  wasmUrl: lib('wasm/'),
  iccUrl: lib('iccs/'),
};

import {
  analyzeDocument,
  renderPageImages,
  renderToCanvas,
  extractBlocks,
  pageNeedsImage,
  canvasToJpeg,
  fitJpeg,
  freeCanvas,
} from './pdfconvert.js';
import { editCover } from './cover.js';

const api = window.api;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// ---------- Utilidades ----------
const fmtSize = (b) =>
  b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
const fmtDate = (t) =>
  new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;
// espera a tela desenhar; com a janela minimizada não há quadros, então o tempo limite segue em frente
const nextFrame = () => new Promise((r) => {
  requestAnimationFrame(() => r());
  setTimeout(r, 60);
});

let toastTimer;
function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = `toast ${kind}`), kind === 'err' ? 7000 : 3500);
}

function confirmBox(text) {
  return new Promise((resolve) => {
    const box = $('#confirm');
    $('#confirm-text').textContent = text;
    box.hidden = false;
    const done = (v) => {
      box.hidden = true;
      $('#confirm-yes').onclick = $('#confirm-no').onclick = box.onclick = null;
      resolve(v);
    };
    $('#confirm-yes').onclick = () => done(true);
    $('#confirm-no').onclick = () => done(false);
    box.onclick = (e) => e.target === box && done(false);
  });
}

async function withLoading(btn, fn) {
  const label = btn.textContent;
  btn.classList.add('loading');
  btn.textContent = '…';
  try {
    return await fn();
  } finally {
    btn.classList.remove('loading');
    btn.textContent = label;
  }
}

// ---------- Janela ----------
$$('[data-win]').forEach((b) => (b.onclick = () => api.win[b.dataset.win]()));

// ---------- Tema (claro / escuro) ----------
const themeBtn = $('#theme-toggle');
const syncThemeBtn = () => {
  const light = document.documentElement.dataset.theme === 'light';
  themeBtn.title = light ? 'Modo noturno' : 'Modo claro';
};
themeBtn.onclick = () => {
  const root = document.documentElement;
  const next = root.dataset.theme === 'light' ? 'dark' : 'light';
  root.classList.add('theme-anim');
  root.dataset.theme = next;
  try { localStorage.setItem('folium-theme', next); } catch {}
  syncThemeBtn();
  setTimeout(() => root.classList.remove('theme-anim'), 400);
};
syncThemeBtn();
// ---------- Atualizações ----------
const updateBtn = $('#btn-update');
updateBtn.onclick = async () => {
  updateBtn.classList.add('loading');
  try {
    const u = await api.update.check();
    if (!u.hasUpdate) return toast(`Você já está na versão mais recente (${u.current}).`, 'ok');
    const box = $('#update-box');
    const size = u.size ? ` · ${(u.size / 1048576).toFixed(0)} MB` : '';
    $('#update-text').textContent = `A versão ${u.latest} está disponível. Você usa a ${u.current}.` +
      (u.fileName ? ` Arquivo: ${u.fileName}${size}.` : '');
    box.hidden = false;
    const close = () => {
      box.hidden = true;
      box.onclick = null;
    };
    $('#update-get').onclick = () => {
      api.update.download(u.downloadUrl);
      toast('O download foi aberto no navegador. Depois, instale o arquivo baixado.', 'ok');
      close();
    };
    $('#update-notes').onclick = (e) => {
      e.preventDefault();
      api.update.download(u.pageUrl);
    };
    $('#update-later').onclick = close;
    box.onclick = (e) => e.target === box && close();
  } catch (err) {
    toast(`Não foi possível verificar: ${err.message}`, 'err');
  } finally {
    updateBtn.classList.remove('loading');
  }
};

document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-ext]');
  if (a) {
    e.preventDefault();
    api.openExternal(a.dataset.ext);
  }
});

// ---------- Navegação com animação ----------
let currentView = 'convert';
function animateIn(el) {
  $$('.reveal', el).forEach((r, i) => r.style.setProperty('--i', i));
  el.classList.remove('active');
  void el.offsetWidth; // reinicia a animação
  el.classList.add('active');
}

function show(view) {
  currentView = view;
  $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
  $$('.view').forEach((v) => v.classList.remove('active'));
  const el = $(`#view-${view}`);
  animateIn(el);
  $('main').scrollTop = 0;
  if (view === 'library') renderLibrary();
  if (view === 'send') enterSend();
  else leaveSend();
}
$$('.nav-item').forEach((n) => (n.onclick = () => show(n.dataset.view)));
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-goto]');
  if (g) show(g.dataset.goto);
});

// ======================================================
// CONVERTER
// ======================================================
const QUALITY = {
  light: { width: 1072, q: 0.72 },
  normal: { width: 1448, q: 0.82 },
  high: { width: 2048, q: 0.9 },
};

// cover: capa personalizada (canvas 1600×2560) · defaultCover: primeira página do PDF
const conv = { pdf: null, name: '', jobId: null, cancelled: false, cover: null, defaultCover: null };
const viewConvert = $('#view-convert');
function setConvState(s) {
  viewConvert.dataset.state = s;
}

// pdf.js 6: o documento é liberado pela tarefa de carregamento
const closePdf = (pdf) => Promise.resolve(pdf.loadingTask?.destroy?.()).catch(() => {});

async function loadPdf(name, data) {
  try {
    if (conv.pdf) await closePdf(conv.pdf);
    conv.pdf = await pdfjsLib.getDocument({ ...PDF_OPTS, data }).promise;
  } catch (e) {
    conv.pdf = null;
    const msg = e?.name === 'PasswordException' ? 'Este PDF é protegido por senha.' : 'Não foi possível abrir este PDF.';
    return toast(msg, 'err');
  }
  conv.name = name;
  conv.cover = null;
  let title = name.replace(/\.pdf$/i, '');
  try {
    const meta = await conv.pdf.getMetadata();
    const t = meta?.info?.Title?.trim();
    if (t && t.length > 2 && !/^untitled|^microsoft word/i.test(t)) title = t;
  } catch {}
  $('#title').value = title;
  $('#file-meta').textContent = `${name} · ${plural(conv.pdf.numPages, 'página', 'páginas')}`;
  const page = await conv.pdf.getPage(1);
  if (conv.defaultCover) freeCanvas(conv.defaultCover);
  conv.defaultCover = await renderToCanvas(page, 1000 / page.getViewport({ scale: 1 }).width);
  page.cleanup();
  drawPreview();
  setConvState('ready');
}

function drawPreview() {
  const src = conv.cover || conv.defaultCover;
  const c = $('#preview');
  c.width = 360;
  c.height = Math.round((360 * src.height) / src.width);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  $('#btn-cover-reset').hidden = !conv.cover;
  $('#cover-wrap').classList.toggle('custom', !!conv.cover);
}

async function chooseCover(file) {
  const r = await editCover(file);
  if (!r) return;
  if (r.error) return toast(r.error, 'err');
  conv.cover = r;
  drawPreview();
  toast('Capa atualizada.', 'ok');
}

$('#btn-cover').onclick = () => $('#cover-file').click();
$('#cover-file').onchange = (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) chooseCover(f);
};
$('#btn-cover-reset').onclick = () => {
  conv.cover = null;
  drawPreview();
};

function setProgress(done, total, text) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  $('#prog-bar').style.width = pct + '%';
  $('#prog-pct').textContent = pct + '%';
  $('#prog-text').textContent = text;
}

async function convert() {
  if (!conv.pdf) return;
  const title = $('#title').value.trim() || conv.name.replace(/\.pdf$/i, '');
  const { width, q } = QUALITY[$('#quality').value] || QUALITY.normal;
  let mode = $('#mode').value;
  const total = conv.pdf.numPages;
  conv.cancelled = false;
  setConvState('progress');
  setProgress(0, total, 'Analisando o PDF…');
  await nextFrame();

  try {
    const info = await analyzeDocument(conv.pdf);
    if (conv.cancelled) return;
    if (mode === 'reflow' && !info.hasText) {
      mode = 'fixed';
      toast('Este PDF não tem texto selecionável (parece escaneado). Usei o modo Página fiel.');
    }
    conv.jobId = await api.book.begin();
    // no modo texto as figuras ficam menores que a tela, para caber com as margens do Kindle
    const imgOpts = { width, quality: q, margins: info.margins, kindleMax: mode === 'reflow' ? { w: 1072, h: 1300 } : undefined };
    let sent = 0;
    for (let i = 1; i <= total; i++) {
      if (conv.cancelled) return;
      setProgress(i - 1, total, `Página ${i} de ${total}`);
      const page = await conv.pdf.getPage(i);
      let out;
      if (mode === 'reflow') {
        const { chars, blocks } = await extractBlocks(page, info.bodyFs, info.headers);
        if (await pageNeedsImage(page, chars)) {
          const img = await renderPageImages(page, imgOpts);
          out = img && { kind: 'image', ...img };
        } else {
          out = blocks.length ? { kind: 'text', blocks } : null;
        }
      } else {
        const img = await renderPageImages(page, imgOpts);
        out = img && { kind: 'image', ...img };
      }
      page.cleanup();
      if (conv.cancelled) return;
      if (!out) continue; // página em branco: pulada
      await api.book.page(conv.jobId, out);
      sent++;
    }
    if (!sent) throw new Error('O PDF não tem páginas com conteúdo.');

    setProgress(total, total, 'Gerando EPUB e versão para Kindle…');
    const coverSrc = conv.cover || conv.defaultCover;
    const cover = {
      data: await canvasToJpeg(coverSrc, 0.9),
      width: coverSrc.width,
      height: coverSrc.height,
      kindle: await fitJpeg(coverSrc, { maxW: 1000, maxH: 1600 }),
      custom: !!conv.cover,
    };
    const thumb = await canvasToJpeg($('#preview'), 0.8);
    const book = await api.book.finish(conv.jobId, { title, sourceName: conv.name, thumb, mode, cover });
    conv.jobId = null;
    updateCount();

    // confirmação rápida e volta para escolher outro PDF
    $('#done-title').textContent = book.title;
    $('#done-meta').textContent = `${plural(book.pages, 'página', 'páginas')} · ${fmtSize(book.size)} · salvo em Arquivos convertidos`;
    setConvState('done');
    setTimeout(() => {
      if (viewConvert.dataset.state === 'done') resetConvert();
    }, 1900);
  } catch (e) {
    if (conv.cancelled) return;
    if (conv.jobId) api.book.cancel(conv.jobId).catch(() => {});
    conv.jobId = null;
    toast(`Falha na conversão: ${e.message}`, 'err');
    setConvState('ready');
  }
}

async function resetConvert() {
  if (conv.pdf) await closePdf(conv.pdf);
  conv.pdf = null;
  conv.cover = null;
  setConvState('empty');
}

const drop = $('#drop');
drop.onclick = async () => {
  const f = await api.pickPdf().catch((e) => toast(e.message, 'err'));
  if (f) loadPdf(f.name, f.data);
};
['dragenter', 'dragover'].forEach((ev) =>
  document.addEventListener(ev, (e) => {
    e.preventDefault();
    if (currentView === 'convert' && viewConvert.dataset.state === 'empty') drop.classList.add('over');
  })
);
['dragleave', 'drop'].forEach((ev) =>
  document.addEventListener(ev, (e) => {
    e.preventDefault();
    if (ev === 'dragleave' && e.relatedTarget) return;
    drop.classList.remove('over');
  })
);
document.addEventListener('drop', async (e) => {
  const files = [...(e.dataTransfer?.files || [])];
  // imagem solta com um PDF aberto = nova capa
  const image = files.find((f) => /^image\//.test(f.type));
  if (image && currentView === 'convert' && viewConvert.dataset.state === 'ready') return chooseCover(image);
  const file = files.find((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!file) return files.length && toast('Solte um arquivo PDF.', 'err');
  if (viewConvert.dataset.state === 'progress') return toast('Aguarde a conversão atual terminar.');
  if (currentView !== 'convert') show('convert');
  loadPdf(file.name, new Uint8Array(await file.arrayBuffer()));
});

$('#btn-convert').onclick = convert;
$('#btn-reset').onclick = resetConvert;
$('#btn-cancel').onclick = async () => {
  conv.cancelled = true;
  if (conv.jobId) await api.book.cancel(conv.jobId).catch(() => {});
  conv.jobId = null;
  setConvState('ready');
  toast('Conversão cancelada.');
};

// ======================================================
// BIBLIOTECA
// ======================================================
const ICONS = {
  send: '<svg viewBox="0 0 24 24"><path d="M4 12l16-8-6 16-2.5-6.5z M11.5 13.5L20 4"/></svg>',
  save: '<svg viewBox="0 0 24 24"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3.5 7.5a2 2 0 012-2h4l2 2h7a2 2 0 012 2v8a2 2 0 01-2 2h-13a2 2 0 01-2-2z"/></svg>',
  del: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>',
};

async function updateCount() {
  const list = await api.library.list();
  const b = $('#lib-count');
  b.textContent = list.length;
  b.hidden = !list.length;
  return list;
}

async function renderLibrary() {
  const list = await updateCount();
  const ul = $('#library');
  ul.innerHTML = '';
  $('#lib-empty').hidden = list.length > 0;
  $('#lib-sub').textContent = list.length
    ? `${plural(list.length, 'arquivo', 'arquivos')} · salvos neste computador`
    : 'Tudo fica salvo neste computador.';

  list.forEach((b, i) => {
    const li = document.createElement('li');
    li.className = 'book';
    li.style.setProperty('--i', i);
    li.innerHTML = `
      <div class="cover"></div>
      <div class="info"><div class="t"></div><div class="m"></div></div>
      <div class="acts">
        <button class="icon-btn" data-a="send" title="Enviar">${ICONS.send}</button>
        <button class="icon-btn" data-a="save" title="Salvar uma cópia">${ICONS.save}</button>
        <button class="icon-btn" data-a="folder" title="Mostrar na pasta">${ICONS.folder}</button>
        <button class="icon-btn del" data-a="del" title="Remover">${ICONS.del}</button>
      </div>`;
    if (b.hasThumb) $('.cover', li).style.backgroundImage = `url("app://thumb/${encodeURIComponent(b.id)}")`;
    $('.t', li).textContent = b.title;
    $('.m', li).textContent = `${plural(b.pages, 'página', 'páginas')} · ${fmtSize(b.size)} · ${fmtDate(b.createdAt)}`;
    li.onclick = async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      try {
        if (a === 'send') {
          sendState.selected = b.id;
          show('send');
        } else if (a === 'save') {
          const p = await api.library.export(b.id);
          if (p) toast('Cópia salva.', 'ok');
        } else if (a === 'folder') {
          await api.library.reveal(b.id);
        } else if (a === 'del') {
          if (!(await confirmBox(`Remover “${b.title}”?`))) return;
          li.classList.add('leaving');
          await api.library.remove(b.id);
          setTimeout(renderLibrary, 330);
        }
      } catch (err) {
        toast(err.message, 'err');
      }
    };
    ul.appendChild(li);
  });
}

// ======================================================
// ENVIAR
// ======================================================
const sendState = { selected: null, poll: null, devices: [], attached: false, settings: null };

async function enterSend() {
  const list = await api.library.list();
  if (!list.some((b) => b.id === sendState.selected)) sendState.selected = list[0]?.id || null;
  renderPicker(list);
  await loadSettings();
  pollKindle();
  clearInterval(sendState.poll);
  sendState.poll = setInterval(pollKindle, 2500);
}

function leaveSend() {
  clearInterval(sendState.poll);
  sendState.poll = null;
}

// ---------- Seletor de arquivo com capa ----------
const picker = $('#send-book');
const pickerBtn = $('.bp-current', picker);
const pickerList = $('.bp-list', picker);
const MODE_LABEL = { reflow: 'Texto ajustável', fixed: 'Página fiel' };

function bookRow(b, { chevron = false } = {}) {
  const meta = [plural(b.pages, 'página', 'páginas'), fmtSize(b.size), MODE_LABEL[b.mode]].filter(Boolean).join(' · ');
  const el = document.createElement('span');
  el.className = 'bp-row';
  el.innerHTML = `<span class="bp-cover"></span><span class="bp-text"><span class="bp-title"></span><span class="bp-meta"></span></span>${
    chevron ? '<svg class="bp-chevron" viewBox="0 0 12 12"><path d="M3 4.5l3 3 3-3"/></svg>' : ''
  }`;
  if (b.hasThumb) $('.bp-cover', el).style.backgroundImage = `url("app://thumb/${encodeURIComponent(b.id)}")`;
  $('.bp-title', el).textContent = b.title;
  $('.bp-meta', el).textContent = meta;
  return el;
}

function renderPicker(list) {
  pickerList.innerHTML = '';
  pickerBtn.innerHTML = '';
  pickerBtn.disabled = !list.length;
  if (!list.length) {
    pickerBtn.innerHTML = '<span class="bp-row"><span class="bp-cover empty"></span><span class="bp-text"><span class="bp-title">Nenhum arquivo convertido</span><span class="bp-meta">Converta um PDF primeiro</span></span></span>';
    return;
  }
  const current = list.find((b) => b.id === sendState.selected) || list[0];
  pickerBtn.appendChild(bookRow(current, { chevron: list.length > 1 }));
  list.forEach((b, i) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.dataset.id = b.id;
    li.tabIndex = -1;
    li.style.setProperty('--i', i);
    li.setAttribute('aria-selected', String(b.id === current.id));
    li.appendChild(bookRow(b));
    pickerList.appendChild(li);
  });
}

function setPicker(open) {
  if (open && pickerList.children.length < 2) return;
  pickerList.hidden = !open;
  picker.classList.toggle('open', open);
  pickerBtn.setAttribute('aria-expanded', String(open));
  if (open) ($('[aria-selected="true"]', pickerList) || pickerList.firstElementChild)?.focus();
}

async function choosePicker(id) {
  setPicker(false);
  pickerBtn.focus();
  if (!id || id === sendState.selected) return;
  sendState.selected = id;
  renderPicker(await api.library.list());
  loadSettings();
  pollKindle();
}

pickerBtn.onclick = () => setPicker(pickerList.hidden);
pickerList.onclick = (e) => choosePicker(e.target.closest('li')?.dataset.id);
pickerList.onkeydown = (e) => {
  const items = [...pickerList.children];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') items[Math.min(items.length - 1, i + 1)]?.focus();
  else if (e.key === 'ArrowUp') items[Math.max(0, i - 1)]?.focus();
  else if (e.key === 'Enter' || e.key === ' ') choosePicker(document.activeElement?.dataset.id);
  else if (e.key === 'Escape') {
    setPicker(false);
    pickerBtn.focus();
  } else return;
  e.preventDefault();
};
document.addEventListener('click', (e) => {
  if (!picker.contains(e.target) && !pickerList.hidden) setPicker(false);
});

const MSG_RECONNECT =
  'O Kindle está ligado ao USB, mas o computador não consegue abrir o armazenamento. Desconecte e conecte o cabo de novo. No PC de mesa, use uma porta traseira.';

async function pollKindle() {
  let st;
  try {
    st = await api.kindle.status();
  } catch {
    return;
  }
  const status = $('#usb-status');
  const devSel = $('#usb-device');
  const note = $('#usb-note');
  const key = st.devices.map((d) => d.id).join('|');
  if (key !== sendState.devices.map((d) => d.id).join('|')) {
    const prev = devSel.value;
    devSel.innerHTML = '';
    st.devices.forEach((d) => {
      const o = document.createElement('option');
      o.value = d.documentsDir;
      o.textContent = d.label;
      devSel.appendChild(o);
    });
    if (st.devices.some((d) => d.documentsDir === prev)) devSel.value = prev;
  }
  sendState.devices = st.devices;
  sendState.attached = st.attached;
  devSel.hidden = st.devices.length < 2;

  if (st.devices.length) {
    status.className = 'status ok';
    status.lastElementChild.textContent =
      st.devices.length === 1 ? `Conectado: ${st.devices[0].label}` : `${st.devices.length} Kindles conectados`;
    note.hidden = true;
  } else if (st.attached) {
    status.className = 'status warn';
    status.lastElementChild.textContent = 'Kindle detectado, mas sem acesso';
    note.hidden = false;
    note.textContent = MSG_RECONNECT;
  } else {
    status.className = 'status';
    status.lastElementChild.textContent = 'Nenhum Kindle conectado';
    note.hidden = false;
    note.innerHTML =
      'Conecte o Kindle com um cabo USB. No PC de mesa, use uma porta USB da <strong>parte traseira</strong>.';
  }
  $('#btn-usb').disabled = !sendState.selected;
  flowTick();
}

// ---------- Fluxo de envio via USB ----------
const flow = { open: false, busy: false, bookId: null, dir: null, timer: null };
const flowBox = $('#usb-flow .flow-box');
const setStep = (step) => (flowBox.dataset.step = step);

function openFlow() {
  if (!sendState.selected) return;
  flow.open = true;
  flow.bookId = sendState.selected;
  $('#usb-flow').hidden = false;
  if (sendState.devices.length) return doUsbSend();
  setStep('wait');
  updateFlowStatus();
  clearInterval(flow.timer);
  flow.timer = setInterval(pollKindle, 1200); // verifica mais rápido enquanto espera
}

function closeFlow() {
  flow.open = false;
  clearInterval(flow.timer);
  $('#usb-flow').hidden = true;
}

function updateFlowStatus() {
  const st = $('#flow-status');
  if (sendState.attached) {
    st.className = 'status warn';
    st.lastElementChild.textContent = 'Kindle detectado, mas sem acesso. Reconecte o cabo.';
  } else {
    st.className = 'status';
    st.lastElementChild.textContent = 'Aguardando o Kindle…';
  }
}

// chamado a cada verificação: se estamos esperando e o Kindle apareceu, envia sozinho
function flowTick() {
  if (!flow.open || flow.busy || flowBox.dataset.step !== 'wait') return;
  updateFlowStatus();
  if (sendState.devices.length) doUsbSend();
}

async function doUsbSend() {
  if (flow.busy) return;
  flow.busy = true;
  clearInterval(flow.timer);
  const dir = $('#usb-device').value || sendState.devices[0]?.documentsDir;
  flow.dir = dir;
  const book = (await api.library.list()).find((b) => b.id === flow.bookId);
  $('#flow-sending-text').textContent = book ? book.title : '';
  setStep('sending');
  try {
    await Promise.all([api.kindle.send(flow.bookId, dir), new Promise((r) => setTimeout(r, 700))]);
    $('#flow-done-text').textContent = `“${book?.title || 'Livro'}” já está no Kindle. Ejete antes de desconectar o cabo.`;
    $('[data-flow="eject"]').hidden = api.platform === 'win32';
    setStep('done');
  } catch (err) {
    $('#flow-error-text').textContent = err.message;
    setStep('error');
  } finally {
    flow.busy = false;
  }
}

$('#btn-usb').onclick = openFlow;
$('#usb-flow').addEventListener('click', async (e) => {
  const a = e.target.closest('[data-flow]')?.dataset.flow;
  if (!a) return;
  if (a === 'cancel' || a === 'close') closeFlow();
  if (a === 'retry') {
    closeFlow();
    openFlow();
  }
  if (a === 'eject') {
    const btn = e.target.closest('button');
    await withLoading(btn, async () => {
      try {
        await api.kindle.eject(flow.dir);
        toast('Kindle ejetado. Já pode desconectar o cabo.', 'ok');
        closeFlow();
        pollKindle();
      } catch (err) {
        toast(`Não foi possível ejetar: ${err.message}`, 'err');
      }
    });
  }
});

// ---------- E-mail ----------
const PRESETS = {
  gmail: { smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpSecure: true },
  outlook: { smtpHost: 'smtp-mail.outlook.com', smtpPort: 587, smtpSecure: false },
  yahoo: { smtpHost: 'smtp.mail.yahoo.com', smtpPort: 465, smtpSecure: true },
  icloud: { smtpHost: 'smtp.mail.me.com', smtpPort: 587, smtpSecure: false },
};
const form = $('#mail-form');

function presetFor(s) {
  for (const [k, p] of Object.entries(PRESETS)) {
    if (p.smtpHost === s.smtpHost && Number(p.smtpPort) === Number(s.smtpPort)) return k;
  }
  return 'custom';
}

function applyPreset(name) {
  form.classList.toggle('custom', name === 'custom');
  const p = PRESETS[name];
  if (!p) return;
  form.smtpHost.value = p.smtpHost;
  form.smtpPort.value = p.smtpPort;
  form.smtpSecure.checked = p.smtpSecure;
}

async function loadSettings() {
  const s = (sendState.settings = await api.settings.get());
  form.kindleEmail.value = s.kindleEmail || '';
  form.smtpUser.value = s.smtpUser || '';
  form.smtpPass.value = '';
  form.smtpPass.placeholder = s.hasPassword ? 'Senha salva · digite para trocar' : 'Senha de app';
  form.smtpHost.value = s.smtpHost || '';
  form.smtpPort.value = s.smtpPort || 465;
  form.smtpSecure.checked = !!s.smtpSecure;
  form.preset.value = presetFor(s);
  form.classList.toggle('custom', form.preset.value === 'custom');

  const ready = s.kindleEmail && s.smtpUser && s.hasPassword;
  const st = $('#mail-status');
  st.className = `status ${ready ? 'ok' : 'off'}`;
  st.lastElementChild.textContent = ready ? `Para: ${s.kindleEmail}` : 'Não configurado';
  $('#btn-mail').disabled = !ready || !sendState.selected;
  if (!ready && !form.classList.contains('open')) form.classList.add('open');
}

form.preset.onchange = () => applyPreset(form.preset.value);
$('#btn-mail-cfg').onclick = () => form.classList.toggle('open');

const formData = () => ({
  kindleEmail: form.kindleEmail.value,
  smtpUser: form.smtpUser.value,
  fromEmail: form.smtpUser.value,
  smtpPass: form.smtpPass.value,
  smtpHost: form.smtpHost.value,
  smtpPort: form.smtpPort.value,
  smtpSecure: form.smtpSecure.checked,
});

form.onsubmit = async (e) => {
  e.preventDefault();
  const k = form.kindleEmail.value.trim();
  if (k && !/@(free\.)?kindle\.(com|cn)$/i.test(k)) {
    toast('Atenção: o e-mail do Kindle normalmente termina com @kindle.com.');
  }
  await api.settings.set(formData());
  await loadSettings();
  form.classList.remove('open');
  toast('Configurações salvas.', 'ok');
};

$('#btn-mail-test').onclick = (e) =>
  withLoading(e.currentTarget, async () => {
    try {
      await api.settings.set(formData());
      await loadSettings();
      await api.mail.test();
      toast('Conexão SMTP funcionando.', 'ok');
    } catch (err) {
      toast(`Falha na conexão: ${err.message}`, 'err');
    }
  });

$('#btn-mail').onclick = (e) =>
  withLoading(e.currentTarget, async () => {
    if (!sendState.selected) return;
    try {
      await api.mail.send(sendState.selected);
      toast('Enviado! O livro aparece no Kindle em alguns minutos.', 'ok');
    } catch (err) {
      toast(`Falha no envio: ${err.message}`, 'err');
    }
  });

// ---------- Ajuda "?" (passar o mouse mostra; clicar fixa) ----------
const pop = $('#popover');
const help = { btn: null, pinned: false, hideTimer: null };

function placePopover(btn) {
  const r = btn.getBoundingClientRect();
  const pw = pop.offsetWidth;
  const ph = pop.offsetHeight;
  const left = Math.min(Math.max(12, r.left + r.width / 2 - pw / 2), window.innerWidth - pw - 12);
  const above = r.top - ph - 10 >= 12;
  pop.classList.toggle('below', !above);
  pop.style.left = `${left}px`;
  pop.style.top = `${above ? r.top - ph - 10 : r.bottom + 10}px`;
}

function showHelp(btn) {
  clearTimeout(help.hideTimer);
  if (help.btn === btn && !pop.hidden) return;
  help.btn?.classList.remove('active');
  help.btn = btn;
  btn.classList.add('active');
  pop.innerHTML = '';
  pop.appendChild($(`#${btn.dataset.help}`).content.cloneNode(true));
  pop.hidden = false;
  pop.style.animation = 'none';
  void pop.offsetWidth;
  pop.style.animation = '';
  placePopover(btn);
}

function hideHelp() {
  help.pinned = false;
  help.btn?.classList.remove('active');
  help.btn = null;
  pop.hidden = true;
}

const scheduleHide = () => {
  if (help.pinned) return;
  clearTimeout(help.hideTimer);
  help.hideTimer = setTimeout(hideHelp, 180);
};

document.addEventListener('mouseover', (e) => {
  const btn = e.target.closest('.help');
  if (btn) return showHelp(btn);
  if (e.target.closest('#popover')) return clearTimeout(help.hideTimer);
});
document.addEventListener('mouseout', (e) => {
  if (e.target.closest('.help, #popover') && !e.relatedTarget?.closest?.('.help, #popover')) scheduleHide();
});
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.help');
  if (btn) {
    e.preventDefault();
    if (help.pinned && help.btn === btn) return hideHelp();
    showHelp(btn);
    help.pinned = true;
    return;
  }
  if (!e.target.closest('#popover') && !pop.hidden) hideHelp();
});
document.addEventListener('keydown', (e) => e.key === 'Escape' && hideHelp());
window.addEventListener('resize', hideHelp);
$('main').addEventListener('scroll', hideHelp);

// ---------- Início ----------
animateIn($('#view-convert'));
updateCount();
