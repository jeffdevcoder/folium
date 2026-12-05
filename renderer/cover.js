// Editor de capa: recorte travado na proporção de capa do Kindle (1600 × 2560, 1:1,6).
export const COVER_W = 1600;
export const COVER_H = 2560;

const $ = (s) => document.querySelector(s);

/**
 * Abre o editor com a imagem escolhida.
 * @returns {Promise<HTMLCanvasElement|null>} canvas 1600×2560 com a capa, ou null se cancelado
 */
export function editCover(file) {
  return new Promise(async (resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    try {
      img.src = url;
      await img.decode();
    } catch {
      URL.revokeObjectURL(url);
      resolve({ error: 'Não foi possível abrir esta imagem.' });
      return;
    }

    const overlay = $('#cover-editor');
    const stage = $('#crop-canvas');
    const zoomInput = $('#crop-zoom');
    const dpr = window.devicePixelRatio || 1;
    // o quadro se adapta à altura da janela (máx. 300 × 480)
    const STAGE_H = Math.max(240, Math.min(480, window.innerHeight - 330));
    const STAGE_W = Math.round((STAGE_H * COVER_W) / COVER_H);
    $('.crop-zoom').style.width = `${Math.max(STAGE_W, 220)}px`;
    stage.width = STAGE_W * dpr;
    stage.height = STAGE_H * dpr;
    stage.style.width = `${STAGE_W}px`;
    stage.style.height = `${STAGE_H}px`;
    const ctx = stage.getContext('2d');

    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const base = Math.max(STAGE_W / iw, STAGE_H / ih); // zoom 1 = imagem cobre todo o quadro
    let zoom = 1;
    let ox = (STAGE_W - iw * base) / 2;
    let oy = (STAGE_H - ih * base) / 2;

    const clamp = () => {
      const s = base * zoom;
      ox = Math.min(0, Math.max(STAGE_W - iw * s, ox));
      oy = Math.min(0, Math.max(STAGE_H - ih * s, oy));
    };
    const draw = () => {
      const s = base * zoom;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#111';
      ctx.fillRect(0, 0, STAGE_W, STAGE_H);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, ox, oy, iw * s, ih * s);
      // resolução real da área recortada
      const srcW = STAGE_W / s;
      const low = srcW < 700;
      $('#crop-res').textContent = `${Math.round(srcW)} × ${Math.round(STAGE_H / s)} px da imagem${low ? ' · baixa resolução, pode ficar borrada' : ''}`;
      $('#crop-res').classList.toggle('warn', low);
    };
    const setZoom = (z, cx = STAGE_W / 2, cy = STAGE_H / 2) => {
      const nz = Math.min(5, Math.max(1, z));
      // mantém fixo o ponto sob o cursor
      ox = cx - ((cx - ox) * nz) / zoom;
      oy = cy - ((cy - oy) * nz) / zoom;
      zoom = nz;
      zoomInput.value = String(zoom);
      clamp();
      draw();
    };

    zoomInput.value = '1';
    clamp();
    draw();

    let drag = null;
    const onDown = (e) => {
      drag = { x: e.clientX, y: e.clientY, ox, oy };
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('dragging');
    };
    const onMove = (e) => {
      if (!drag) return;
      ox = drag.ox + (e.clientX - drag.x);
      oy = drag.oy + (e.clientY - drag.y);
      clamp();
      draw();
    };
    const onUp = () => {
      drag = null;
      stage.classList.remove('dragging');
    };
    const onWheel = (e) => {
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      setZoom(zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08), e.clientX - r.left, e.clientY - r.top);
    };
    const onZoom = () => setZoom(Number(zoomInput.value));

    const finish = (result) => {
      stage.removeEventListener('pointerdown', onDown);
      stage.removeEventListener('pointermove', onMove);
      stage.removeEventListener('pointerup', onUp);
      stage.removeEventListener('wheel', onWheel);
      zoomInput.removeEventListener('input', onZoom);
      $('#crop-apply').onclick = $('#crop-cancel').onclick = null;
      document.removeEventListener('keydown', onKey);
      overlay.hidden = true;
      URL.revokeObjectURL(url);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') finish(null);
      if (e.key === 'Enter') apply();
    };
    const apply = () => {
      const out = document.createElement('canvas');
      out.width = COVER_W;
      out.height = COVER_H;
      const o = out.getContext('2d', { alpha: false });
      const k = COVER_W / STAGE_W;
      const s = base * zoom;
      o.fillStyle = '#fff';
      o.fillRect(0, 0, COVER_W, COVER_H);
      o.imageSmoothingQuality = 'high';
      o.drawImage(img, ox * k, oy * k, iw * s * k, ih * s * k);
      finish(out);
    };

    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('wheel', onWheel, { passive: false });
    zoomInput.addEventListener('input', onZoom);
    document.addEventListener('keydown', onKey);
    $('#crop-apply').onclick = apply;
    $('#crop-cancel').onclick = () => finish(null);

    overlay.hidden = false;
    const box = overlay.firstElementChild;
    box.style.animation = 'none';
    void box.offsetWidth;
    box.style.animation = '';
  });
}
