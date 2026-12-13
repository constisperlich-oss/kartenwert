// Nachgebildete API-Antworten (Formate wie TCGdex v2 / pokemontcg.io v2) für Offline-Tests.
// Preise sind Testwerte, keine echten Marktpreise.

const now = new Date().toISOString();
const ASSET = 'https://assets.tcgdex.net/de/sv/sv03.5';

const pricing = (base, opts = {}) => ({
  cardmarket: {
    updated: now, unit: 'EUR', idProduct: 700000 + Math.round(base),
    avg: base * 1.02, low: base * 0.7, trend: base, avg1: base * 0.98, avg7: base * 1.01, avg30: base * 0.95,
    'avg-holo': opts.rev ? opts.rev * 1.01 : null, 'low-holo': opts.rev ? opts.rev * 0.8 : null, 'trend-holo': opts.rev || null,
    'avg1-holo': null, 'avg7-holo': opts.rev || null, 'avg30-holo': opts.rev ? opts.rev * 0.97 : null,
  },
  tcgplayer: {
    updated: now, unit: 'USD',
    [opts.holo ? 'holofoil' : 'normal']: { productId: 1, lowPrice: base * 0.9, midPrice: base * 1.2, highPrice: base * 3, marketPrice: base * 1.08, directLowPrice: null },
    ...(opts.rev ? { 'reverse-holofoil': { productId: 1, lowPrice: opts.rev * 0.9, midPrice: opts.rev * 1.1, highPrice: opts.rev * 2, marketPrice: opts.rev * 1.07 } } : {}),
  },
});

const SET151 = { id: 'sv03.5', name: '151', logo: 'https://assets.tcgdex.net/de/sv/sv03.5/logo', symbol: 'https://assets.tcgdex.net/univ/sv/sv03.5/symbol', cardCount: { total: 207, official: 165 } };
const SETBASE = { id: 'base1', name: 'Grundset', logo: null, cardCount: { total: 102, official: 102 } };
const SETOTHER = { id: 'sv04', name: 'Paradoxrift', logo: null, cardCount: { total: 266, official: 182 } };
const SETX = { id: 'sm1', name: 'Sonne & Mond', logo: null, cardCount: { total: 173, official: 149 } };

const cards = {
  'sv03.5-001': { localId: '001', de: 'Bisasam', en: 'Bulbasaur', rarity: 'Häufig', price: 0.35, rev: 1.2, hp: 70 },
  'sv03.5-006': { localId: '006', de: 'Glurak-ex', en: 'Charizard ex', rarity: 'Doppelselten', price: 4.8, hp: 330, holo: true },
  'sv03.5-025': { localId: '025', de: 'Pikachu', en: 'Pikachu', rarity: 'Häufig', price: 0.6, rev: 2.4, hp: 60 },
  'sv03.5-199': { localId: '199', de: 'Glurak-ex', en: 'Charizard ex', rarity: 'Besondere Illustration selten', price: 98, hp: 330, holo: true },
  'base1-4': { localId: '4', de: 'Glurak', en: 'Charizard', rarity: 'Selten', price: 420, hp: 120, holo: true, set: SETBASE },
};

function fullCard(id, lang) {
  const c = cards[id];
  if (!c) return null;
  const set = c.set || SET151;
  return {
    id, localId: c.localId, name: lang === 'en' ? c.en : c.de,
    image: `${ASSET}/${c.localId}`,
    category: 'Pokemon', illustrator: 'Testillustrator', rarity: c.rarity, hp: c.hp,
    set: { ...set, name: lang === 'en' && set === SET151 ? '151' : set.name },
    variants: c.holo ? { normal: false, reverse: false, holo: true, firstEdition: id === 'base1-4' } : { normal: true, reverse: !!c.rev, holo: false, firstEdition: false },
    pricing: pricing(c.price, { rev: c.rev, holo: c.holo }),
  };
}

function setDetails(id, lang) {
  const set = [SET151, SETBASE, SETOTHER, SETX].find((s) => s.id === id);
  if (!set) return null;
  const list = Object.entries(cards)
    .filter(([cid, c]) => (c.set || SET151) === set)
    .map(([cid, c]) => ({ id: cid, localId: c.localId, name: lang === 'en' ? c.en : c.de, image: `${ASSET}/${c.localId}` }));
  return { ...set, abbreviation: set === SET151 ? { official: 'MEW' } : undefined, releaseDate: '2023-09-22', serie: { id: 'sv', name: 'Karmesin & Purpur' }, cards: list };
}

function tcgdex(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/v2\/([a-z-]+)\/(sets|cards)(?:\/([^/]+))?$/);
  if (!m) return null;
  const [, lang, ep, id] = m;
  if (ep === 'sets' && !id) return [SETBASE, SETX, SET151, SETOTHER];
  if (ep === 'sets') return setDetails(decodeURIComponent(id), lang);
  if (ep === 'cards' && id) return fullCard(decodeURIComponent(id), lang);
  const name = (u.searchParams.get('name') || '').toLowerCase();
  const localId = (u.searchParams.get('localId') || '').replace(/^eq:/, '');
  return Object.entries(cards)
    .filter(([cid, c]) => (name ? (lang === 'en' ? c.en : c.de).toLowerCase().includes(name) : true) && (localId ? c.localId === localId : true))
    .map(([cid, c]) => ({ id: cid, localId: c.localId, name: lang === 'en' ? c.en : c.de, image: `${ASSET}/${c.localId}` }));
}

function ptcg(url) {
  const u = new URL(url);
  if (u.pathname === '/v2/sets') {
    return { data: [{ id: 'sv3pt5', name: '151', series: 'Scarlet & Violet', printedTotal: 165, total: 207, ptcgoCode: 'MEW', releaseDate: '2023/09/22' }, { id: 'base1', name: 'Base', series: 'Base', printedTotal: 102, total: 102, ptcgoCode: 'BS', releaseDate: '1999/01/09' }] };
  }
  const q = u.searchParams.get('q') || '';
  const toP = ([cid, c]) => {
    const set = c.set || SET151;
    return {
      id: cid === 'base1-4' ? 'base1-4' : 'sv3pt5-' + parseInt(c.localId, 10),
      name: c.en, number: String(parseInt(c.localId, 10)), rarity: c.rarity,
      set: { id: set === SET151 ? 'sv3pt5' : 'base1', name: set === SET151 ? '151' : 'Base', printedTotal: set.cardCount.official },
      images: { small: `${ASSET}/${c.localId}/low.webp`, large: `${ASSET}/${c.localId}/high.webp` },
      cardmarket: { url: 'https://prices.pokemontcg.io/cardmarket/' + cid, updatedAt: now.slice(0, 10).replace(/-/g, '/'), prices: { averageSellPrice: c.price * 1.03, lowPrice: c.price * 0.72, trendPrice: c.price * 1.01, avg30: c.price * 0.96, reverseHoloTrend: c.rev || null } },
      tcgplayer: { url: 'https://prices.pokemontcg.io/tcgplayer/' + cid, updatedAt: now.slice(0, 10).replace(/-/g, '/'), prices: { [c.holo ? 'holofoil' : 'normal']: { low: c.price, mid: c.price * 1.2, high: c.price * 3, market: c.price * 1.1 }, ...(cid === 'base1-4' ? { '1stEditionHolofoil': { market: 9000 } } : {}) } },
    };
  };
  let list = Object.entries(cards);
  if (q.startsWith('set.id:')) list = list.filter(([cid, c]) => (c.set || SET151) === SET151);
  const num = q.match(/number:"?([A-Z0-9]+)"?/i)?.[1];
  if (num) list = list.filter(([, c]) => String(parseInt(c.localId, 10)) === num);
  return { data: list.map(toP), page: 1, pageSize: 250, count: list.length, totalCount: list.length };
}

// Platzhalter-Kartenbild (neutral, kein Motiv)
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');

export async function installMocks(context, log = []) {
  await context.route(/https:\/\/api\.tcgdex\.net\/.*/, (r) => {
    log.push(r.request().url());
    const body = tcgdex(r.request().url());
    return body ? r.fulfill({ json: body, headers: { 'access-control-allow-origin': '*' } }) : r.fulfill({ status: 404, body: '{"error":"not found"}', headers: { 'access-control-allow-origin': '*' } });
  });
  await context.route(/https:\/\/api\.pokemontcg\.io\/.*/, (r) => {
    log.push(r.request().url());
    return r.fulfill({ json: ptcg(r.request().url()), headers: { 'access-control-allow-origin': '*' } });
  });
  await context.route(/https:\/\/api\.frankfurter\.(dev|app)\/.*/, (r) => r.fulfill({ json: { amount: 1, base: 'USD', date: '2026-12-11', rates: { EUR: 0.9123 } }, headers: { 'access-control-allow-origin': '*' } }));
  await context.route(/https:\/\/assets\.tcgdex\.net\/.*/, (r) => r.fulfill({ body: PNG_1PX, contentType: 'image/png' }));
  await context.route(/https:\/\/images\.pokemontcg\.io\/.*/, (r) => r.fulfill({ body: PNG_1PX, contentType: 'image/png' }));
}
