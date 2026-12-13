// Datenquellen: TCGdex (mehrsprachig, Cardmarket + TCGplayer) und pokemontcg.io (optional, zweite Quelle)
import { cacheGet, cacheSet, getSettings } from './store.js';
import { fromTcgdex, fromPokemonTcg, mergePrices } from './pricing.js';
import { norm, normNum, similarity } from './util.js';

export const TCGDEX = 'https://api.tcgdex.net/v2';
export const PTCG = 'https://api.pokemontcg.io/v2';

export class ApiError extends Error {}

const inflight = new Map();
const H = 3600e3;

// Mit Wiederholung bei Serverfehlern (5xx) und Verbindungsabbrüchen
async function getJSON(url, opts = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await getJSONOnce(url, opts);
    } catch (e) {
      if (attempt >= 2 || !e.retry) throw e;
      await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
    }
  }
}

async function getJSONOnce(url, { timeout = 15000, headers } = {}) {
  if (inflight.has(url)) return inflight.get(url);
  const p = (async () => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(url, { signal: ctl.signal, headers });
      if (r.status === 404) return null;
      if (r.status === 429) throw new ApiError('Zu viele Anfragen – bitte kurz warten.');
      if (!r.ok) throw Object.assign(new ApiError(`Server antwortet mit Fehler ${r.status}`), { retry: r.status >= 500 });
      return await r.json();
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (e.name === 'AbortError') throw Object.assign(new ApiError('Zeitüberschreitung bei ' + new URL(url).host), { retry: true });
      throw Object.assign(new ApiError('Keine Verbindung zu ' + new URL(url).host), { retry: true });
    } finally {
      clearTimeout(t);
    }
  })();
  inflight.set(url, p);
  p.finally(() => setTimeout(() => inflight.delete(url), 50)).catch(() => {});
  return p;
}

// ---------------- TCGdex ----------------

export const imgUrl = (base, q = 'high') => (base ? `${base}/${q}.webp` : null);
export const logoUrl = (base) => (!base ? null : /\.(png|jpe?g|webp)$/i.test(base) ? base : `${base}.webp`);

export async function tcgdexSets(lang) {
  const key = `sets.${lang}`;
  const c = cacheGet(key);
  if (c) return c;
  const data = await getJSON(`${TCGDEX}/${lang}/sets`);
  const list = (data || []).filter((s) => !isPocketSet(s.id)).map((s) => ({ id: s.id, name: s.name, logo: s.logo || null, symbol: s.symbol || null, official: s.cardCount?.official ?? null, total: s.cardCount?.total ?? null }));
  if (list.length) cacheSet(key, list, 72 * H);
  return list;
}

export async function tcgdexSet(lang, id) {
  const key = `set.${lang}.${id}`;
  const c = cacheGet(key);
  if (c) return c;
  const s = await getJSON(`${TCGDEX}/${lang}/sets/${encodeURIComponent(id)}`);
  if (!s) return null;
  const v = {
    id: s.id,
    name: s.name,
    logo: s.logo || null,
    symbol: s.symbol || null,
    official: s.cardCount?.official ?? null,
    total: s.cardCount?.total ?? null,
    releaseDate: s.releaseDate || null,
    serie: s.serie?.name || null,
    abbr: s.abbreviation?.official || s.tcgOnline || null,
    cards: (s.cards || []).map((c) => ({ id: c.id, localId: c.localId, name: c.name, image: c.image || null })),
  };
  cacheSet(key, v, 7 * 24 * H);
  return v;
}

export const tcgdexCardRaw = (lang, id) => getJSON(`${TCGDEX}/${lang}/cards/${encodeURIComponent(id)}`);

export async function tcgdexSearch(lang, name) {
  const q = String(name).trim();
  if (!q) return [];
  const data = await getJSON(`${TCGDEX}/${lang}/cards?name=${encodeURIComponent(q)}`);
  return (data || []).filter((c) => !isPocketSet(setIdOf(c.id))).map((c) => ({ id: c.id, localId: c.localId, name: c.name, image: c.image || null, lang }));
}

export async function tcgdexByLocalId(lang, localId) {
  const data = await getJSON(`${TCGDEX}/${lang}/cards?localId=${encodeURIComponent('eq:' + localId)}`);
  return (data || []).filter((c) => !isPocketSet(setIdOf(c.id))).map((c) => ({ id: c.id, localId: c.localId, name: c.name, image: c.image || null, lang }));
}

// Set-ID aus einer Karten-ID ableiten ("sv03.5-025" -> "sv03.5")
export const setIdOf = (cardId) => String(cardId).replace(/-[^-]+$/, '');

// Sets des digitalen „TCG Pocket“ (keine echten Karten) ausblenden
export const isPocketSet = (id) => /^(P-A|[AB]\d)/.test(String(id));

function variantKey(v) {
  const stamps = (v?.stamp || []).map((x) => String(x).toLowerCase());
  if (stamps.includes('1st-edition')) return 'firstEdition';
  const t = String(v?.type || '').toLowerCase();
  if (t === 'holo' || t === 'normal' || t === 'reverse') return t;
  return null;
}

function hasPrices(p) {
  return !!(p && (p.cardmarket || p.tcgplayer));
}

export function normTcgdexCard(c, lang) {
  const vprices = {};
  for (const v of c.variants_detailed || []) {
    const k = variantKey(v);
    if (!k || !v.pricing) continue;
    const p = fromTcgdex(v.pricing);
    p.specific = k; // Preise gehören genau zu dieser Variante (z. B. eigene 1.-Edition-Produkt-ID)
    if (hasPrices(p) && !vprices[k]) vprices[k] = p;
  }
  return {
    id: c.id,
    lang,
    name: c.name,
    localId: c.localId,
    setId: c.set?.id || setIdOf(c.id),
    setName: c.set?.name || '',
    setTotal: c.set?.cardCount?.official ?? null,
    setLogo: c.set?.logo || null,
    setSymbol: c.set?.symbol || null,
    rarity: c.rarity || '',
    category: c.category || '',
    hp: c.hp ?? null,
    types: c.types || [],
    illustrator: c.illustrator || '',
    image: c.image || null,
    variants: c.variants || {},
    prices: fromTcgdex(c.pricing),
    vprices,
    ptcgPrices: null,
  };
}

/** Vollständige Karte inkl. Preise laden. */
export async function getFullCard(lang, id, { withPtcg } = {}) {
  if (String(id).startsWith('ptcg:')) return getPtcgCard(id.slice(5));
  const [main, en] = await Promise.all([
    tcgdexCardRaw(lang, id),
    lang !== 'en' ? tcgdexCardRaw('en', id).catch(() => null) : Promise.resolve(null),
  ]);
  const src = main || en;
  if (!src) return null;
  const card = normTcgdexCard(src, main ? lang : 'en');
  const enCard = lang === 'en' ? main : en;
  card.nameEn = enCard?.name || null;
  card.setNameEn = enCard?.set?.name || null;
  if (!card.image && enCard?.image) card.image = enCard.image;
  if (enCard && main && enCard !== main) {
    const ep = normTcgdexCard(enCard, 'en');
    if (!hasPrices(card.prices)) card.prices = ep.prices;
    for (const [k, v] of Object.entries(ep.vprices)) if (!card.vprices[k]) card.vprices[k] = v;
    if (!Object.keys(card.variants).length) card.variants = ep.variants;
  }
  if (withPtcg ?? getSettings().ptcg) {
    try {
      await enrichPtcg(card);
    } catch (e) {
      card.ptcgError = e.message;
    }
  }
  return card;
}

export function pricesFor(card, variant) {
  const base = card.vprices?.[variant] || card.prices;
  if (!card.ptcgPrices) return base;
  const m = mergePrices(base, card.ptcgPrices);
  if (base?.specific) m.specific = base.specific;
  return m;
}

// ---------------- pokemontcg.io ----------------

function ptcgHeaders() {
  const k = getSettings().ptcgKey;
  return k ? { 'X-Api-Key': k } : undefined;
}

export async function ptcgQuery(q, { pageSize = 30, select, orderBy } = {}) {
  let url = `${PTCG}/cards?q=${encodeURIComponent(q)}&pageSize=${pageSize}`;
  if (select) url += `&select=${select}`;
  if (orderBy) url += `&orderBy=${orderBy}`;
  const data = await getJSON(url, { timeout: 20000, headers: ptcgHeaders() });
  return data?.data || [];
}

function ptcgNumber(localId) {
  const s = String(localId).toUpperCase();
  return /^\d+$/.test(s) ? String(parseInt(s, 10)) : s;
}

/** Passende Karte bei pokemontcg.io finden und Preise ergänzen. */
export async function enrichPtcg(card) {
  const num = ptcgNumber(card.localId);
  const nameEn = card.nameEn || (card.lang === 'en' ? card.name : null);
  const queries = [];
  if (card.setTotal) queries.push(`number:"${num}" set.printedTotal:${card.setTotal}`);
  if (nameEn) queries.push(`name:"${nameEn.replace(/"/g, '')}" number:"${num}"`);
  let best = null;
  for (const q of queries) {
    const res = await ptcgQuery(q, { pageSize: 40, select: 'id,name,number,set,tcgplayer,cardmarket,images' });
    const scored = res
      .filter((c) => normNum(c.number) === normNum(card.localId))
      .map((c) => {
        let s = 0;
        if (nameEn) s += similarity(norm(c.name), norm(nameEn)) * 2;
        if (card.setTotal && c.set?.printedTotal === card.setTotal) s += 1;
        if (card.setNameEn && c.set?.name) s += similarity(norm(c.set.name), norm(card.setNameEn)) * 1.5;
        return { c, s };
      })
      .sort((a, b) => b.s - a.s);
    if (scored.length && scored[0].s >= (nameEn ? 2.2 : 1)) {
      best = scored[0].c;
      break;
    }
  }
  if (!best) return null;
  card.ptcgId = best.id;
  card.ptcgPrices = fromPokemonTcg(best);
  if (!card.image && best.images?.large) card.imageFull = best.images.large;
  return best;
}

// Karte nur aus pokemontcg.io (wenn TCGdex sie nicht kennt)
export async function getPtcgCard(pid) {
  const d = await getJSON(`${PTCG}/cards/${encodeURIComponent(pid)}`, { timeout: 20000, headers: ptcgHeaders() });
  const c = d?.data;
  if (!c) return null;
  const tv = c.tcgplayer?.prices || {};
  return {
    id: 'ptcg:' + c.id, lang: 'en', name: c.name, nameEn: c.name, localId: c.number,
    setId: c.set?.id, setName: c.set?.name || '', setNameEn: c.set?.name || '', setTotal: c.set?.printedTotal ?? null,
    setLogo: c.set?.images?.logo || null, setSymbol: c.set?.images?.symbol || null,
    rarity: c.rarity || '', category: c.supertype || '', hp: c.hp ? +c.hp : null, types: c.types || [], illustrator: c.artist || '',
    image: c.images?.large || c.images?.small || null,
    variants: { normal: !!tv.normal, holo: !!(tv.holofoil || tv.unlimitedHolofoil), reverse: !!tv.reverseHolofoil, firstEdition: !!(tv['1stEditionHolofoil'] || tv['1stEditionNormal']) },
    prices: fromPokemonTcg(c), vprices: {}, ptcgPrices: null, ptcgTried: true, ptcgId: c.id,
  };
}

// Kandidaten aus pokemontcg.io (Rückfallebene der Erkennung)
export async function ptcgCandidates(info) {
  const out = [];
  const sel = 'id,name,number,set,images';
  const toCand = (c, base, why) => ({ id: 'ptcg:' + c.id, lang: 'en', localId: c.number, name: c.name, image: c.images?.small || null, setId: c.set?.id, setName: c.set?.name || '', setTotal: c.set?.printedTotal ?? null, base, why });
  for (const n of info.numbers.slice(0, 2)) {
    const q = /^\d+$/.test(n.total) ? `number:${n.num} set.printedTotal:${n.total}` : `number:${n.num}`;
    for (const c of await ptcgQuery(q, { pageSize: 30, select: sel })) out.push(toCand(c, 45 * n.conf, ['Nummer']));
  }
  for (const p of info.promos.slice(0, 1)) {
    for (const c of await ptcgQuery(`number:${p.prefix}${p.num.padStart(2, '0')} OR number:${p.prefix}${p.num.padStart(3, '0')}`, { pageSize: 30, select: sel })) out.push(toCand(c, 40, ['Promo-Nummer']));
  }
  if (!out.length) {
    const sp = info.names?.[0];
    if (sp) for (const c of await ptcgQuery(`name:"${String(sp.name).replace(/"/g, '')}*"`, { pageSize: 60, select: sel })) out.push(toCand(c, 15, []));
  }
  return out;
}

export async function ptcgSets() {
  const c = cacheGet('ptcg.sets');
  if (c) return c;
  const data = await getJSON(`${PTCG}/sets?orderBy=-releaseDate&pageSize=250`, { timeout: 20000, headers: ptcgHeaders() });
  const list = (data?.data || []).map((s) => ({ id: s.id, name: s.name, series: s.series, printedTotal: s.printedTotal, total: s.total, code: s.ptcgoCode || '', releaseDate: s.releaseDate }));
  if (list.length) cacheSet('ptcg.sets', list, 72 * H);
  return list;
}

export async function ptcgSetCards(setId) {
  return ptcgQuery(`set.id:${setId}`, { pageSize: 250, select: 'id,name,number,rarity,images,tcgplayer,cardmarket' });
}

// ---------------- Wechselkurs ----------------

export async function fetchUsdEur() {
  const urls = ['https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR', 'https://api.frankfurter.app/latest?from=USD&to=EUR'];
  for (const u of urls) {
    try {
      const d = await getJSON(u, { timeout: 8000 });
      const r = d?.rates?.EUR;
      if (r > 0.3 && r < 3) return { rate: r, date: d.date || null };
    } catch { /* nächste Quelle */ }
  }
  return null;
}
