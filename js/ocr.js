// Texterkennung (Tesseract.js, lokal mitgeliefert – keine Bilder verlassen das Gerät)

let workerP = null;
let progressCb = null;
let queue = Promise.resolve();

const abs = (p) => new URL(p, document.baseURI).href;

function loadScript(src) {
  return new Promise((res, rej) => {
    if (window.Tesseract) return res();
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => res();
    s.onerror = () => rej(new Error('OCR-Modul konnte nicht geladen werden'));
    document.head.appendChild(s);
  });
}

export function onOcrProgress(cb) {
  progressCb = cb;
}

export function getWorker() {
  if (!workerP) {
    workerP = (async () => {
      await loadScript(abs('vendor/tesseract/tesseract.min.js'));
      const w = await window.Tesseract.createWorker(['deu', 'eng'], 1, {
        workerPath: abs('vendor/tesseract/worker.min.js'),
        corePath: abs('vendor/tesseract/'),
        langPath: abs('vendor/lang'),
        gzip: true,
        logger: (m) => progressCb && progressCb(m),
      });
      return w;
    })();
    workerP.catch(() => {
      workerP = null;
    });
  }
  return workerP;
}

/** Text in einem Canvas erkennen. psm: Tesseract page segmentation mode */
export function ocr(canvas, psm = '11') {
  // Aufrufe nacheinander ausführen (ein Worker)
  const job = queue.then(async () => {
    const w = await getWorker();
    await w.setParameters({ tessedit_pageseg_mode: String(psm), preserve_interword_spaces: '1' });
    const { data } = await w.recognize(canvas);
    return data?.text || '';
  });
  queue = job.catch(() => {});
  return job;
}

// ---------------- Bildvorbereitung ----------------

/** Ausschnitt (in Pixeln der Quelle) als vergrößertes, kontrastverstärktes Graustufenbild */
export function prepRegion(src, sx, sy, sw, sh, { targetW = 1600, invert = false } = {}) {
  const scale = Math.min(4, Math.max(1, targetW / sw));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale);
  c.height = Math.round(sh * scale);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
    d[i] = y;
    hist[y]++;
  }
  // Kontrast strecken (2 % / 98 %)
  const n = d.length / 4;
  let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > n * 0.02) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.02) { hi = i; break; } }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    let y = ((d[i] - lo) * 255) / span;
    y = y < 0 ? 0 : y > 255 ? 255 : y;
    if (invert) y = 255 - y;
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  g.putImageData(img, 0, 0);
  return c;
}


/** Bild/Video auf Canvas mit maximaler Kantenlänge */
export function toCanvas(src, maxSide = 2400) {
  const w = src.videoWidth || src.naturalWidth || src.width;
  const h = src.videoHeight || src.naturalHeight || src.height;
  const s = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * s);
  c.height = Math.round(h * s);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/** OCR auf einem Hilfs-Canvas und danach dessen Speicher freigeben (iOS begrenzt Canvas-Speicher) */
async function ocrOnce(c, psm) {
  try {
    return await ocr(c, psm);
  } finally {
    c.width = c.height = 0;
  }
}

/**
 * Liest die typischen Bereiche einer Karte aus (Karte füllt das Canvas, Hochformat 63:88).
 * Mehrere Leseversuche mit verschiedenen Ausschnitten/Modi, bis Name bzw. Nummer gefunden sind
 * (die winzige Kartennummer liest jede Variante bei anderen Karten zuverlässig).
 * hasName/hasNumber: Prüffunktionen auf dem gelesenen Text. quick: nur je ein Versuch (Auto-Scan).
 * Gibt {nameText, bottomText, fullText?} zurück.
 */
export async function readCard(card, { full = false, quick = false, onStep, hasName = () => true, hasNumber = () => true } = {}) {
  const W = card.width, Hh = card.height;
  const R = (x0, y0, x1, y1, targetW) => prepRegion(card, W * x0, Hh * y0, W * (x1 - x0), Hh * (y1 - y0), { targetW });
  onStep?.('Name wird gelesen …');
  let nameText = await ocrOnce(R(0, 0, 1, 0.16, 1500), '11');
  if (!quick && !hasName(nameText)) nameText += '\n' + (await ocrOnce(R(0, 0.01, 0.75, 0.15, 1500), '6'));
  // Nummer: unten links (seit 2020) oder unten rechts (ältere Karten)
  const tries = [
    async () => ocrOnce(R(0, 0.86, 1, 1, 2000), '11'),
    async () => (await ocrOnce(R(0, 0.88, 0.6, 1, 1600), '6')) + '\n' + (await ocrOnce(R(0.4, 0.88, 1, 1, 1600), '6')),
    async () => (await ocrOnce(R(0, 0.88, 0.6, 1, 1600), '11')) + '\n' + (await ocrOnce(R(0.4, 0.88, 1, 1, 1600), '11')),
    async () => (await ocrOnce(R(0, 0.87, 0.6, 1, 2400), '11')) + '\n' + (await ocrOnce(R(0.4, 0.87, 1, 1, 2400), '11')),
  ];
  let bottomText = '';
  for (let i = 0; i < (quick ? 1 : tries.length); i++) {
    onStep?.(i ? `Kartennummer wird gelesen (Versuch ${i + 1}/${tries.length}) …` : 'Kartennummer wird gelesen …');
    bottomText += (bottomText ? '\n' : '') + (await tries[i]());
    if (hasNumber(bottomText)) break;
  }
  let fullText = '';
  if (full) {
    onStep?.('Ganze Karte wird gelesen …');
    fullText = await ocrOnce(R(0, 0, 1, 1, 1400), '11');
  }
  return { nameText, bottomText, fullText };
}

/** Ganzes Foto lesen (Karte irgendwo im Bild) */
export async function readPhoto(canvas, { onStep } = {}) {
  onStep?.('Foto wird gelesen …');
  const c = prepRegion(canvas, 0, 0, canvas.width, canvas.height, { targetW: Math.min(2400, Math.max(1600, canvas.width)) });
  return ocr(c, '11');
}
