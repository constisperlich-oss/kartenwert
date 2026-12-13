// Lokale Speicherung: Sammlung, Einstellungen, Verlauf, Caches
import { uid, today } from './util.js';
import { CONDITIONS } from './pricing.js';

const K = {
  col: 'kw.collection.v1',
  set: 'kw.settings.v1',
  hist: 'kw.history.v1',
};

function read(key, fallback) {
  try {
    const s = localStorage.getItem(key);
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
}
function write(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
    return true;
  } catch (e) {
    console.warn('Speichern fehlgeschlagen', e);
    return false;
  }
}

// ---- Einstellungen ----
export const DEFAULT_SETTINGS = {
  lang: 'de',
  ptcg: true,
  ptcgKey: '',
  basis: 'auto',
  usdEur: 0.92,
  autoRate: true,
  rateDate: null,
  cond: Object.fromEntries(CONDITIONS.map((c) => [c.id, c.factor])),
};
let settings = { ...DEFAULT_SETTINGS, ...read(K.set, {}) };
settings.cond = { ...DEFAULT_SETTINGS.cond, ...(settings.cond || {}) };
export const getSettings = () => settings;
export function saveSettings(patch) {
  settings = { ...settings, ...patch };
  write(K.set, settings);
  return settings;
}

// ---- Sammlung ----
// Eintrag: {uid, cardId, lang, name, setId, setName, setTotal, localId, rarity, image, variant, condition, cardLang, qty, buyPrice, note, addedAt,
//           prices (normalisiert), priceAt, est:{value,level,score}, hist:[[date,value]]}
let collection = read(K.col, []);
if (!Array.isArray(collection)) collection = [];
const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => fn());

export const getCollection = () => collection;
function persist() {
  const ok = write(K.col, collection);
  emit();
  return ok;
}

export function addItem(item) {
  // gleiche Karte + Variante + Zustand + Sprache zusammenfassen
  const same = collection.find(
    (c) => c.cardId === item.cardId && c.variant === item.variant && c.condition === item.condition && c.cardLang === item.cardLang && !item.note && !c.note && (c.buyPrice ?? null) === (item.buyPrice ?? null)
  );
  if (same) {
    same.qty += item.qty || 1;
    Object.assign(same, pickPriceFields(item));
    persist();
    return same;
  }
  const it = { uid: uid(), addedAt: new Date().toISOString(), qty: 1, hist: [], ...item };
  if (it.est?.value != null && !it.hist.length) it.hist = [[today(), it.est.value]];
  collection.unshift(it);
  persist();
  return it;
}
function pickPriceFields(item) {
  const o = {};
  for (const k of ['prices', 'priceAt', 'est', 'image']) if (item[k] !== undefined) o[k] = item[k];
  return o;
}
export function updateItem(id, patch) {
  const it = collection.find((c) => c.uid === id);
  if (!it) return null;
  Object.assign(it, patch);
  persist();
  return it;
}
export function setItemPrice(id, prices, est) {
  const it = collection.find((c) => c.uid === id);
  if (!it) return;
  it.prices = prices;
  it.priceAt = new Date().toISOString();
  it.est = est && est.value != null ? { value: est.value, level: est.level, score: est.score, low: est.low, high: est.high, trend30: est.trend30 ?? null } : null;
  if (est?.value != null) {
    const d = today();
    it.hist = (it.hist || []).filter((h) => h[0] !== d);
    it.hist.push([d, est.value]);
    if (it.hist.length > 40) it.hist = it.hist.slice(-40);
  }
}
export function commit() {
  return persist();
}
export function removeItem(id) {
  collection = collection.filter((c) => c.uid !== id);
  persist();
}
export function clearCollection() {
  collection = [];
  write(K.hist, []);
  persist();
}
export function ownedCount(cardId) {
  return collection.filter((c) => c.cardId === cardId).reduce((s, c) => s + (c.qty || 1), 0);
}

// ---- Wertverlauf der Sammlung (ein Punkt pro Tag) ----
export const getHistory = () => read(K.hist, []);
export function snapshotValue() {
  const total = totals();
  const h = getHistory().filter((p) => p.d !== today());
  h.push({ d: today(), v: Math.round(total.value * 100) / 100, n: total.count });
  write(K.hist, h.slice(-400));
}

export function itemValue(it) {
  return it.est?.value != null ? it.est.value * (it.qty || 1) : 0;
}
export function totals() {
  let value = 0, count = 0, cost = 0, costKnownValue = 0, unpriced = 0;
  for (const it of collection) {
    const q = it.qty || 1;
    count += q;
    value += itemValue(it);
    if (it.est?.value == null) unpriced += q;
    if (it.buyPrice != null) {
      cost += it.buyPrice * q;
      costKnownValue += itemValue(it);
    }
  }
  return { value, count, entries: collection.length, cost, costKnownValue, unpriced };
}

// ---- Backup ----
export function exportJSON() {
  return JSON.stringify({ app: 'Kartenwert', version: 1, exportedAt: new Date().toISOString(), settings, collection, history: getHistory() }, null, 1);
}
export function importJSON(text, mode = 'merge') {
  const data = JSON.parse(text);
  const items = Array.isArray(data) ? data : data.collection;
  if (!Array.isArray(items)) throw new Error('Keine Sammlung in der Datei gefunden.');
  const valid = items.filter((i) => i && i.cardId && i.name);
  if (mode === 'replace') collection = [];
  const have = new Set(collection.map((c) => c.uid));
  let added = 0;
  for (const it of valid) {
    if (it.uid && have.has(it.uid)) continue;
    collection.push({ uid: it.uid || uid(), qty: 1, hist: [], ...it });
    added++;
  }
  if (Array.isArray(data.history) && !getHistory().length) write(K.hist, data.history);
  persist();
  return added;
}

export function toCSV() {
  const head = ['Name', 'Set', 'Nummer', 'Seltenheit', 'Variante', 'Zustand', 'Sprache', 'Anzahl', 'Einzelwert EUR', 'Gesamtwert EUR', 'Kaufpreis EUR', 'Verlässlichkeit', 'Preisstand', 'Notiz', 'Karten-ID'];
  const rows = collection.map((c) => [
    c.name, c.setName, `${c.localId}/${c.setTotal ?? ''}`, c.rarity || '', c.variant, c.condition, c.cardLang || '', c.qty,
    dec(c.est?.value), dec(c.est?.value != null ? c.est.value * c.qty : null), dec(c.buyPrice), c.est?.level || '', c.priceAt ? c.priceAt.slice(0, 10) : '', c.note || '', c.cardId,
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n');
}
const dec = (v) => (v == null ? '' : String(Math.round(v * 100) / 100).replace('.', ','));
const csvCell = (v) => {
  const s = String(v ?? '');
  return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

// ---- Cache (localStorage mit Ablaufzeit) ----
const CP = 'kw.cache.';
export function cacheGet(key) {
  try {
    const s = localStorage.getItem(CP + key);
    if (!s) return null;
    const { t, ttl, v } = JSON.parse(s);
    if (Date.now() - t > ttl) {
      localStorage.removeItem(CP + key);
      return null;
    }
    return v;
  } catch {
    return null;
  }
}
export function cacheSet(key, v, ttlMs) {
  try {
    localStorage.setItem(CP + key, JSON.stringify({ t: Date.now(), ttl: ttlMs, v }));
  } catch {
    // Speicher voll: alte Cache-Einträge löschen und noch einmal versuchen
    try {
      Object.keys(localStorage).filter((k) => k.startsWith(CP)).forEach((k) => localStorage.removeItem(k));
      localStorage.setItem(CP + key, JSON.stringify({ t: Date.now(), ttl: ttlMs, v }));
    } catch { /* egal */ }
  }
}
