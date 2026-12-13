// Kleine Hilfsfunktionen, ohne DOM-Abhängigkeit wo möglich (für Node-Tests nutzbar)

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const eurFmt = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const eurFmt0 = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const usdFmt = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'USD' });
const numFmt = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });

export function eur(v, round = false) {
  if (v == null || !isFinite(v)) return '–';
  return (round && Math.abs(v) >= 1000 ? eurFmt0 : eurFmt).format(v);
}
export function usd(v) {
  if (v == null || !isFinite(v)) return '–';
  return usdFmt.format(v);
}
export const num = (v) => (v == null || !isFinite(v) ? '–' : numFmt.format(v));
export function pct(v, digits = 0) {
  if (v == null || !isFinite(v)) return '–';
  const s = (v * 100).toFixed(digits).replace('.', ',');
  return (v > 0 ? '+' : '') + s + ' %';
}

// Lokales Datum als YYYY-MM-DD (nicht toISOString, das wäre UTC)
export function today(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function fmtDate(iso) {
  if (!iso) return '–';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(iso + 'T12:00:00') : new Date(iso);
  if (isNaN(d)) return '–';
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
export function daysSince(iso, now = Date.now()) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (isNaN(t)) return null;
  return (now - t) / 86400000;
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// Text für Vergleiche normalisieren: Kleinbuchstaben, ohne Akzente, nur Buchstaben/Ziffern
export function norm(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Array(b.length + 1);
  let cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + c);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

// Ähnlichkeit 0..1 zweier (bereits normalisierter) Strings
export function similarity(a, b) {
  if (!a || !b) return 0;
  const m = Math.max(a.length, b.length);
  return 1 - levenshtein(a, b) / m;
}

// Ähnlichkeit eines Kartennamens mit einem OCR-Text: bester Treffer über Teilstücke
export function nameScore(cardName, ocrText) {
  const n = norm(String(cardName).replace(/\b(ex|gx|v|vmax|vstar|vunion|break|lv\.?x|prime|legend|star|δ)\b/gi, ' '));
  if (!n) return 0;
  const hay = norm(ocrText);
  if (!hay) return 0;
  if (hay.includes(n)) return 1;
  // Fenster gleicher Länge über den OCR-Text schieben
  let best = 0;
  const L = n.length;
  for (let w = Math.max(3, L - 2); w <= L + 2; w++) {
    for (let i = 0; i + w <= hay.length; i++) {
      const s = similarity(n, hay.slice(i, i + w));
      if (s > best) best = s;
      if (best === 1) return 1;
    }
  }
  return best;
}

export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function median(arr) {
  const a = arr.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// Gewichteter Median: items = [{v, w}]
export function weightedMedian(items) {
  const a = items.filter((x) => x.v != null && isFinite(x.v) && x.v > 0 && x.w > 0).sort((x, y) => x.v - y.v);
  if (!a.length) return null;
  const total = a.reduce((s, x) => s + x.w, 0);
  let acc = 0;
  for (let i = 0; i < a.length; i++) {
    acc += a[i].w;
    if (acc > total / 2) return a[i].v;
    if (acc === total / 2) return (a[i].v + a[i + 1].v) / 2;
  }
  return a[a.length - 1].v;
}

// Nummer normalisieren: "025" -> "25", "TG05" -> "TG5", "sv045" -> "SV45"
export function normNum(s) {
  const m = String(s ?? '').trim().toUpperCase().match(/^([A-Z]*)0*(\d+)([A-Z]?)$/);
  if (!m) return String(s ?? '').trim().toUpperCase();
  return m[1] + String(parseInt(m[2], 10)) + m[3];
}
