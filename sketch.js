'use strict';

// =====================================================================
// CONFIGURAZIONE
// =====================================================================
const STRIPS     = 400;        // numero di strisce per asse
const BLUR       = 0.12;       // raggio di sfumatura (frazione delle strisce)
const EASE       = 0.6;        // lag del cursore (per frame a 60fps)
const MAX_DPR    = 2;
const OVERLAP    = 1.5;        // sovrapposizione strisce (evita le fessure)
const BG_COLOR   = '#000';     // colore dietro le zone trasparenti dei PNG

// =====================================================================
// PROFILO DI DEFORMAZIONE (precalcolato una sola volta)
// ---------------------------------------------------------------------
// Il profilo originale è  blur(blur(M*A + (1-M)*B)).  Il blur è lineare,
// quindi si precalcolano A e B sfumati e cumulati; a ogni frame basta
// una combinazione lineare: O(STRIPS) invece di O(STRIPS * raggio).
// =====================================================================
function boxBlur(src, r) {
  const n = src.length;
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + src[i];
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - r);
    const b = Math.min(n - 1, i + r);
    out[i] = (prefix[b + 1] - prefix[a]) / (b - a + 1);
  }
  return out;
}

function cumulativeProfile(firstHalf) {
  const base = new Float64Array(STRIPS);
  for (let i = 0; i < STRIPS; i++) base[i] = (i < STRIPS / 2) === firstHalf ? 2 : 0;
  const r = Math.floor(STRIPS * BLUR);
  const smooth = boxBlur(boxBlur(base, r), r);
  const cum = new Float64Array(STRIPS + 1);
  for (let i = 0; i < STRIPS; i++) cum[i + 1] = cum[i] + smooth[i];
  return cum;
}

const CUM_A = cumulativeProfile(true);
const CUM_B = cumulativeProfile(false);

// Scrive in `out` (STRIPS+1 valori) le posizioni dei bordi delle strisce.
function computeEdges(m, size, out) {
  const k = 1 - m;
  const scale = size / (m * CUM_A[STRIPS] + k * CUM_B[STRIPS]);
  for (let i = 0; i <= STRIPS; i++) out[i] = (m * CUM_A[i] + k * CUM_B[i]) * scale;
}

// =====================================================================
// AUTOPILOTA (un asse indipendente)
// =====================================================================
const easeInOutQuint = (t) =>
  t < 0.5 ? 16 * t ** 5 : 1 - (-2 * t + 2) ** 5 / 2;

const rand = (a, b) => a + Math.random() * (b - a);

class IdleAxis {
  constructor(minDist, speedMin, speedMax) {
    Object.assign(this, { minDist, speedMin, speedMax });
    this.start = 0; this.target = 0; this.progress = 1; this.speed = speedMin;
  }
  reset() { this.progress = 1; }
  update(current, size, steps) {
    this.progress += this.speed * steps;
    if (this.progress >= 1) {
      this.progress = 0;
      this.start = current;
      let next = -1;
      for (let i = 0; i < 30; i++) {
        const c = Math.random() * size;
        if (Math.abs(c - current) > size * this.minDist) { next = c; break; }
      }
      if (next < 0) next = current > size / 2 ? rand(0, size * 0.15) : rand(size * 0.85, size);
      this.target = next;
      this.speed = rand(this.speedMin, this.speedMax);
    }
    return this.start + (this.target - this.start) * easeInOutQuint(this.progress);
  }
}

// =====================================================================
// RENDER
// =====================================================================
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d', { alpha: false });
const hint = document.getElementById('hint');

const srcCanvas = document.createElement('canvas');   // immagine già scalata
const srcCtx = srcCanvas.getContext('2d');
const bufX = document.createElement('canvas');        // passaggio asse X
const bufCtx = bufX.getContext('2d', { alpha: false });

const edgesX = new Float64Array(STRIPS + 1);
const edgesY = new Float64Array(STRIPS + 1);

const idleX = new IdleAxis(0.45, 0.003, 0.007);
const idleY = new IdleAxis(0.40, 0.004, 0.008);

let image = null;                        // immagine corrente (trascinata)
let imageURL = null;                     // object URL da liberare al cambio
let W = 0, H = 0, dpr = 1;               // dimensioni in pixel reali
let mouseX = 0, mouseY = 0, mouseIn = false;
let hoverX = 0, splitY = 0;
let lastTime = 0;

function setSmoothing(c) {
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
}

// Ridimensiona l'immagine alla dimensione del canvas una volta sola,
// così ogni frame le strisce copiano pixel 1:1 invece di riscalare il file originale.
function prepareSource() {
  if (!image || !W || !H) return;
  srcCanvas.width = W;
  srcCanvas.height = H;
  // sfondo pieno: le zone trasparenti dei PNG diventano nere invece di
  // lasciar vedere i frame precedenti (che creavano scie e ripetizioni)
  srcCtx.fillStyle = BG_COLOR;
  srcCtx.fillRect(0, 0, W, H);
  setSmoothing(srcCtx);
  srcCtx.drawImage(image, 0, 0, W, H);
}

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  W = Math.round(window.innerWidth * dpr);
  H = Math.round(window.innerHeight * dpr);
  canvas.width = bufX.width = W;
  canvas.height = bufX.height = H;
  setSmoothing(ctx);
  setSmoothing(bufCtx);
  prepareSource();
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!image) return;

  // passi normalizzati a 60fps: velocità identica su qualsiasi refresh rate
  const steps = lastTime ? Math.min((now - lastTime) / (1000 / 60), 4) : 1;
  lastTime = now;

  let targetX, targetY;
  if (mouseIn) {
    targetX = Math.min(Math.max(mouseX * dpr, 0), W);
    targetY = Math.min(Math.max(mouseY * dpr, H * 0.05), H * 0.95);
    idleX.reset();
    idleY.reset();
  } else {
    targetX = idleX.update(hoverX, W, steps);
    targetY = idleY.update(splitY, H, steps);
  }

  const ease = 1 - Math.pow(1 - EASE, steps);
  hoverX += (targetX - hoverX) * ease;
  splitY += (targetY - splitY) * ease;

  computeEdges(hoverX / W, W, edgesX);
  computeEdges(splitY / H, H, edgesY);

  const sw = W / STRIPS;
  const sh = H / STRIPS;

  // pulisce i due livelli a ogni frame: nessun residuo dei frame precedenti
  bufCtx.fillStyle = BG_COLOR;
  bufCtx.fillRect(0, 0, W, H);
  ctx.fillStyle = BG_COLOR;
  ctx.fillRect(0, 0, W, H);

  // 1. asse X: strisce verticali dall'immagine al buffer
  for (let i = 0; i < STRIPS; i++) {
    const dx = edgesX[i];
    bufCtx.drawImage(srcCanvas, i * sw, 0, sw, H, dx, 0, edgesX[i + 1] - dx + OVERLAP, H);
  }

  // 2. asse Y: strisce orizzontali dal buffer allo schermo
  for (let i = 0; i < STRIPS; i++) {
    const dy = edgesY[i];
    ctx.drawImage(bufX, 0, i * sh, W, sh, 0, dy, W, edgesY[i + 1] - dy + OVERLAP);
  }
}

// =====================================================================
// DRAG & DROP
// =====================================================================
function loadFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    if (imageURL) URL.revokeObjectURL(imageURL);
    imageURL = url;
    image = img;
    prepareSource();
    document.body.classList.add('has-image');
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    console.warn(`Impossibile leggere "${file.name}"`);
  };
  img.src = url;
}

let dragDepth = 0;

window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  document.body.classList.add('dragging');
});

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  if (--dragDepth <= 0) {
    dragDepth = 0;
    document.body.classList.remove('dragging');
  }
});

window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
  loadFile(file);
});

// =====================================================================
// INPUT
// =====================================================================
window.addEventListener('pointermove', (e) => {
  mouseX = e.clientX;
  mouseY = e.clientY;
  mouseIn = true;
});
document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) mouseIn = false; });
window.addEventListener('blur', () => { mouseIn = false; });

window.addEventListener('resize', resize);

// =====================================================================
// AVVIO
// =====================================================================
resize();
hoverX = W / 2;
splitY = H / 2;
requestAnimationFrame(frame);
