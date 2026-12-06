// Aplica o tema salvo antes da primeira pintura (evita "flash" do tema errado).
(() => {
  let t = 'dark';
  try { t = localStorage.getItem('folium-theme') || 'dark'; } catch {}
  document.documentElement.dataset.theme = t;
})();
