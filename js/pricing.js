// Preislogik: Normalisierung der Quellen + kombinierter Schätzwert mit Verlässlichkeit
import { weightedMedian, daysSince } from './util.js';

export const VARIANTS = {
  normal: 'Normal',
  holo: 'Holo',
  reverse: 'Reverse Holo',
  firstEdition: '1. Edition',
};

export const CONDITIONS = [
  { id: 'NM', label: 'Near Mint', factor: 1 },
  { id: 'EX', label: 'Excellent', factor: 0.85 },
  { id: 'GD', label: 'Good', factor: 0.7 },
  { id: 'LP', label: 'Light Played', factor: 0.55 },
  { id: 'PL', label: 'Played', factor: 0.4 },
  { id: 'PO', label: 'Poor', factor: 0.25 },
];

const nz = (v) => (typeof v === 'number' && isFinite(v) && v > 0 ? v : null);
const tkey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');

// ---- Normalisierung ----------------------------------------------------

// TCGdex: pricing = { cardmarket: {updated, unit, idProduct, avg, low, trend, avg1, avg7, avg30, 'avg-holo', ...}, tcgplayer: {updated, unit, normal:{lowPrice,...}, 'reverse-holofoil':{...}} }
export function fromTcgdex(pricing) {
  const out = { cardmarket: null, tcgplayer: null };
  if (!pricing || typeof pricing !== 'object') return out;
  const cm = pricing.cardmarket;
  if (cm && typeof cm === 'object') {
    const base = { avg: nz(cm.avg), low: nz(cm.low), trend: nz(cm.trend), avg1: nz(cm.avg1), avg7: nz(cm.avg7), avg30: nz(cm.avg30) };
    const foil = { avg: nz(cm['avg-holo']), low: nz(cm['low-holo']), trend: nz(cm['trend-holo']), avg1: nz(cm['avg1-holo']), avg7: nz(cm['avg7-holo']), avg30: nz(cm['avg30-holo']) };
    if (hasAny(base) || hasAny(foil)) {
      out.cardmarket = { updated: cm.updated || null, idProduct: cm.idProduct || null, base, foil, via: 'TCGdex' };
    }
  }
  const tp = pricing.tcgplayer;
  if (tp && typeof tp === 'object') {
    const variants = {};
    for (const [k, v] of Object.entries(tp)) {
      if (!v || typeof v !== 'object') continue;
      const e = { low: nz(v.lowPrice), mid: nz(v.midPrice), high: nz(v.highPrice), market: nz(v.marketPrice), directLow: nz(v.directLowPrice) };
      if (hasAny(e)) variants[tkey(k)] = e;
    }
    if (Object.keys(variants).length) out.tcgplayer = { updated: tp.updated || null, variants, via: 'TCGdex' };
  }
  return out;
}

// pokemontcg.io v2: card.cardmarket = {url, updatedAt, prices:{averageSellPrice, lowPrice, trendPrice, avg1, avg7, avg30, reverseHoloSell, reverseHoloLow, reverseHoloTrend, reverseHoloAvg1, ...}}, card.tcgplayer = {url, updatedAt, prices:{normal:{low,mid,high,market,directLow}, holofoil, reverseHolofoil, '1stEditionHolofoil', ...}}
export function fromPokemonTcg(card) {
  const out = { cardmarket: null, tcgplayer: null };
  if (!card) return out;
  const cm = card.cardmarket;
  if (cm && cm.prices) {
    const p = cm.prices;
    const base = { avg: nz(p.averageSellPrice), low: nz(p.lowPrice), trend: nz(p.trendPrice), avg1: nz(p.avg1), avg7: nz(p.avg7), avg30: nz(p.avg30) };
    const foil = { avg: nz(p.reverseHoloSell), low: nz(p.reverseHoloLow), trend: nz(p.reverseHoloTrend), avg1: nz(p.reverseHoloAvg1), avg7: nz(p.reverseHoloAvg7), avg30: nz(p.reverseHoloAvg30) };
    if (hasAny(base) || hasAny(foil)) out.cardmarket = { updated: toIso(cm.updatedAt), url: cm.url || null, base, foil, via: 'pokemontcg.io' };
  }
  const tp = card.tcgplayer;
  if (tp && tp.prices) {
    const variants = {};
    for (const [k, v] of Object.entries(tp.prices)) {
      if (!v) continue;
      const e = { low: nz(v.low), mid: nz(v.mid), high: nz(v.high), market: nz(v.market), directLow: nz(v.directLow) };
      if (hasAny(e)) variants[tkey(k)] = e;
    }
    if (Object.keys(variants).length) out.tcgplayer = { updated: toIso(tp.updatedAt), url: tp.url || null, variants, via: 'pokemontcg.io' };
  }
  return out;
}

// pokemontcg.io liefert "2026/12/12" – in ISO umwandeln
function toIso(s) {
  if (!s) return null;
  const m = String(s).match(/^(\d{4})\/(\d{2})\/(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T00:00:00Z` : s;
}

function hasAny(o) {
  return !!o && Object.values(o).some((v) => v != null);
}

// Zwei Preisobjekte zusammenführen. a = Hauptquelle (TCGdex, über Produkt-IDs zugeordnet), b = Zweitquelle.
// Die Hauptquelle hat Vorrang; die Zweitquelle füllt nur Lücken und dient zur Gegenprüfung (check).
export function mergePrices(a, b) {
  const main = (blk) => (blk?.base ? blk.base.trend ?? blk.base.avg30 ?? blk.base.avg : blk?.variants ? Object.values(blk.variants)[0]?.market ?? null : null);
  const pick = (x, y) => {
    if (!x) return y ? { ...y } : null;
    const merged = { ...x, via: [...new Set([x.via, y?.via].filter(Boolean))].join(' + ') || x.via };
    if (!y) return merged;
    if (!merged.url && y.url) merged.url = y.url;
    const mx = main(x), my = main(y);
    const ratio = mx && my ? Math.max(mx, my) / Math.min(mx, my) : 1;
    if (mx && my) merged.check = { other: my, ratio, via: y.via };
    if (ratio <= 2.5) {
      // Lücken nur mit plausiblen Werten füllen
      if (x.base) {
        merged.base = fill(x.base, y.base);
        merged.foil = fill(x.foil, y.foil);
      }
      if (x.variants) merged.variants = { ...y.variants, ...x.variants };
    }
    return merged;
  };
  return { cardmarket: pick(a?.cardmarket, b?.cardmarket), tcgplayer: pick(a?.tcgplayer, b?.tcgplayer) };
}
function fill(x, y) {
  const r = { ...(x || {}) };
  for (const [k, v] of Object.entries(y || {})) if (r[k] == null && v != null) r[k] = v;
  return r;
}

// ---- Schätzwert --------------------------------------------------------

const TCG_KEYS = {
  normal: ['normal', 'unlimitednormal'],
  holo: ['holofoil', 'unlimitedholofoil'],
  reverse: ['reverseholofoil'],
  firstEdition: ['1steditionholofoil', '1steditionnormal', '1stedition'],
};

export function pickTcgVariant(variants, variant) {
  if (!variants) return { entry: null, key: null, fallback: false };
  for (const k of TCG_KEYS[variant] || []) if (variants[k]) return { entry: variants[k], key: k, fallback: false };
  const keys = Object.keys(variants);
  // Nur eine Variante vorhanden und Normal/Holo gewünscht: die nehmen (Karte existiert nur so)
  if (keys.length === 1 && (variant === 'normal' || variant === 'holo')) return { entry: variants[keys[0]], key: keys[0], fallback: false };
  if (variant === 'normal' && variants.holofoil) return { entry: variants.holofoil, key: 'holofoil', fallback: true };
  if (variant === 'holo' && variants.normal) return { entry: variants.normal, key: 'normal', fallback: true };
  return { entry: null, key: null, fallback: false };
}

/**
 * Berechnet den Preis einer Karte.
 * @param prices {cardmarket, tcgplayer} (normalisiert)
 * @param opts {variant, usdEur, basis, conditionFactor, now}
 * @returns {value, low, high, score, level, indicators:[{key,label,eur,raw,cur,w,src}], notes:[]}
 */
export function estimate(prices, opts = {}) {
  const variant = opts.variant || 'normal';
  const rate = opts.usdEur > 0 ? opts.usdEur : 0.92;
  const basis = opts.basis || 'auto';
  const factor = opts.conditionFactor ?? 1;
  const now = opts.now ?? Date.now();
  const notes = [];
  const ind = [];
  const cm = prices?.cardmarket;
  const tp = prices?.tcgplayer;
  // Preise stammen aus genau dieser Variante (TCGdex variants_detailed, z. B. eigene 1.-Edition-Produkte)
  const specific = prices?.specific === variant;
  let score = 100;
  let variantFallback = false;

  if (cm) {
    let block = cm.base;
    let lbl = '';
    if (variant === 'reverse') {
      if (hasAny(cm.foil)) {
        block = cm.foil;
        lbl = ' (Reverse)';
      } else {
        block = null;
        notes.push('Cardmarket führt für diese Karte keine Reverse-Holo-Preise.');
      }
    }
    if (block) {
      // 1. Edition: Cardmarket-Preisführer mischt Auflagen → nur anzeigen, wenn TCGplayer einen 1.-Edition-Preis hat
      const tpFirst = variant === 'firstEdition' && tp && pickTcgVariant(tp.variants, 'firstEdition').entry;
      const w1 = variant === 'firstEdition' && !specific ? (tpFirst ? 0 : 0.5) : 1;
      ind.push({ key: 'cm-trend', label: 'Cardmarket Trend' + lbl, eur: block.trend, w: 3 * w1, src: 'cm' });
      ind.push({ key: 'cm-avg30', label: 'Cardmarket Ø 30 Tage' + lbl, eur: block.avg30, w: 2 * w1, src: 'cm' });
      ind.push({ key: 'cm-avg7', label: 'Cardmarket Ø 7 Tage' + lbl, eur: block.avg7, w: 1.5 * w1, src: 'cm' });
      ind.push({ key: 'cm-avg1', label: 'Cardmarket Ø 1 Tag' + lbl, eur: block.avg1, w: 0, src: 'cm' });
      ind.push({ key: 'cm-avg', label: 'Cardmarket Ø Verkaufspreis' + lbl, eur: block.avg, w: 1 * w1, src: 'cm' });
      ind.push({ key: 'cm-low', label: 'Cardmarket Ab-Preis' + lbl, eur: block.low, w: 0, src: 'cm' });
      if (variant === 'firstEdition' && !specific) notes.push('Für die 1. Edition gibt es hier keinen eigenen Cardmarket-Preis – TCGplayer wird stärker gewichtet.');
    }
  }
  if (tp) {
    let { entry, key, fallback } = pickTcgVariant(tp.variants, variant);
    if (!entry && specific) {
      // variantenspezifische Daten: TCGplayer führt sie oft unter „holofoil“/„normal“
      key = ['holofoil', 'normal', 'unlimitedholofoil'].find((k) => tp.variants?.[k]) || Object.keys(tp.variants || {})[0];
      entry = key ? tp.variants[key] : null;
    }
    if (entry) {
      if (fallback) {
        variantFallback = true;
        notes.push(`TCGplayer: keine Preise für „${VARIANTS[variant]}“, ersatzweise ${key} verwendet.`);
      }
      const c = (v) => (v != null ? v * rate : null);
      const w = fallback ? 0.5 : variant === 'firstEdition' ? 3 : 2;
      ind.push({ key: 'tcg-market', label: 'TCGplayer Marktpreis', eur: c(entry.market), raw: entry.market, cur: 'USD', w, src: 'tcg' });
      ind.push({ key: 'tcg-mid', label: 'TCGplayer Mittelpreis', eur: c(entry.mid), raw: entry.mid, cur: 'USD', w: entry.market ? 0 : w * 0.5, src: 'tcg' });
      ind.push({ key: 'tcg-low', label: 'TCGplayer Ab-Preis', eur: c(entry.low), raw: entry.low, cur: 'USD', w: 0, src: 'tcg' });
    } else if (Object.keys(tp.variants || {}).length) {
      notes.push(`TCGplayer: keine Preise für „${VARIANTS[variant]}“.`);
    }
  }

  const usable = ind.filter((i) => i.eur != null && i.w > 0);
  let value = null;
  if (basis !== 'auto') {
    const hit = ind.find((i) => i.key === basis && i.eur != null);
    if (hit) value = hit.eur;
    else notes.push('Gewählte Preisbasis nicht verfügbar – kombinierter Schätzwert verwendet.');
  }
  if (value == null) value = weightedMedian(usable.map((i) => ({ v: i.eur, w: i.w })));

  if (value == null) {
    return { value: null, low: null, high: null, score: 0, level: 'keine', indicators: ind, notes: notes.length ? notes : ['Keine Preisdaten gefunden.'] };
  }

  // Verlässlichkeit bewerten
  const markets = new Set(usable.map((i) => i.src));
  if (markets.size < 2) {
    score -= 15;
    notes.push('Nur eine Preisquelle verfügbar.');
  }
  if (!markets.has('cm')) {
    score -= 10;
    notes.push('Kein Cardmarket-Preis – Wert basiert auf US-Marktpreisen.');
  }
  const vals = usable.map((i) => i.eur);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const spread = lo > 0 ? hi / lo : 1;
  if (spread > 2.5) {
    score -= 30;
    notes.push('Die Quellen weichen stark voneinander ab.');
  } else if (spread > 1.6) {
    score -= 15;
    notes.push('Die Quellen weichen spürbar voneinander ab.');
  }
  // Trend vs. 30-Tage-Schnitt: starke Bewegung
  const tr = ind.find((i) => i.key === 'cm-trend')?.eur;
  const a30 = ind.find((i) => i.key === 'cm-avg30')?.eur;
  if (tr && a30) {
    const mv = tr / a30 - 1;
    if (Math.abs(mv) > 0.3) {
      score -= 10;
      notes.push(`Preis bewegt sich stark (Trend ${mv > 0 ? '+' : ''}${Math.round(mv * 100)} % ggü. 30-Tage-Schnitt).`);
    }
  }
  // Gegenprüfung mit der Zweitquelle
  for (const [blk, nm] of [[cm, 'Cardmarket'], [tp, 'TCGplayer']]) {
    if (blk?.check?.ratio > 2.5) {
      score -= 15;
      notes.push(`${nm}-Daten der Zweitquelle (${blk.check.via}) weichen stark ab – Hauptquelle verwendet, bitte im Zweifel auf ${nm} prüfen.`);
    }
  }
  const ages = [cm?.updated, tp?.updated].map((d) => daysSince(d, now)).filter((d) => d != null);
  if (ages.length) {
    const age = Math.min(...ages);
    if (age > 14) {
      score -= 25;
      notes.push(`Preisdaten sind ${Math.round(age)} Tage alt.`);
    } else if (age > 4) {
      score -= 10;
      notes.push(`Preisdaten sind ${Math.round(age)} Tage alt.`);
    }
  }
  if (variantFallback) score -= 15;
  if (variant === 'firstEdition' && !specific) score -= 10;
  if (usable.length === 1) score -= 10;
  score = Math.max(5, Math.min(100, score));
  const level = score >= 75 ? 'hoch' : score >= 50 ? 'mittel' : 'niedrig';

  return {
    value: round2(value * factor),
    low: round2(lo * factor),
    high: round2(hi * factor),
    score,
    level,
    indicators: ind,
    notes,
    trend30: tr && a30 ? tr / a30 - 1 : null,
  };
}

export const round2 = (v) => (v == null ? null : Math.round(v * 100) / 100);

// Welche Varianten gibt es für eine Karte? (aus TCGdex-variants + vorhandenen Preisen)
export function availableVariants(card) {
  const v = card?.variants || {};
  const out = [];
  if (v.normal) out.push('normal');
  if (v.holo) out.push('holo');
  if (v.reverse) out.push('reverse');
  if (v.firstEdition) out.push('firstEdition');
  const tv = card?.prices?.tcgplayer?.variants || {};
  if (!out.includes('reverse') && tv.reverseholofoil) out.push('reverse');
  if (!out.includes('holo') && tv.holofoil) out.push('holo');
  if (!out.includes('firstEdition') && (tv['1steditionholofoil'] || tv['1steditionnormal'])) out.push('firstEdition');
  if (!out.length) out.push('normal');
  return out;
}

// Sinnvolle Standard-Variante: Holo-Karten (seltene) → holo, sonst normal
export function defaultVariant(card) {
  const vs = availableVariants(card);
  if (vs.includes('normal')) return 'normal';
  if (vs.includes('holo')) return 'holo';
  return vs[0];
}
