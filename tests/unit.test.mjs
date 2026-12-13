// Unit-Tests: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseOcr, setNames, findNames, findCandidates, verdict } from '../js/recognize.js';
import { estimate, fromTcgdex, fromPokemonTcg, mergePrices, availableVariants } from '../js/pricing.js';
import { nameScore, normNum, weightedMedian, today } from '../js/util.js';

setNames(JSON.parse(readFileSync(new URL('../data/pokemon-names.json', import.meta.url), 'utf8')));

test('Kartennummern werden erkannt (auch mit OCR-Fehlern)', () => {
  assert.deepEqual(parseOcr('Illus. 5ban Graphics  PAR DE 025/182 G').numbers.map((n) => [n.num, n.total]), [['25', '182']]);
  assert.equal(parseOcr('PAR DE 025/182').setCode, 'PAR');
  assert.equal(parseOcr('PAR DE 025/182').cardLang, 'de');
  assert.deepEqual(parseOcr('4/102 ●').numbers.map((n) => [n.num, n.total]), [['4', '102']]);
  assert.deepEqual(parseOcr('O25/l65').numbers.map((n) => [n.num, n.total]), [['25', '165']]);
  assert.deepEqual(parseOcr('TG05/TG30').numbers.map((n) => [n.num, n.total]), [['TG5', 'TG30']]);
  assert.deepEqual(parseOcr('MEW DE 0061165').numbers.map((n) => [n.num, n.total]), [['6', '165']]);
  assert.equal(parseOcr('Schwäche ×2  Resistenz  Rückzug').numbers.length, 0);
  assert.equal(parseOcr('Basis  Glurak  KP 120').hp, 120);
});

test('Pokémon-Namen werden unscharf gefunden', () => {
  assert.equal(findNames('Phase 2  Glurak  KP 180')[0].id, 6);
  assert.equal(findNames('Gluralk ex')[0].id, 6); // OCR-Fehler
  assert.equal(findNames('Charizard ex 330 HP')[0].id, 6);
  assert.equal(findNames('Pikachu')[0].id, 25);
  assert.equal(findNames('Basis Mewtu')[0].id, 150);
});

test('Namensähnlichkeit', () => {
  assert.equal(nameScore('Glurak-ex', 'Phase 2 Glurak ex KP 330'), 1);
  assert.ok(nameScore('Glurak', 'Gluruk') > 0.8);
  assert.ok(nameScore('Turtok', 'Phase 2 Glurak') < 0.6);
  assert.equal(normNum('025'), '25');
  assert.equal(normNum('TG05'), 'TG5');
});

test('Gewichteter Median', () => {
  assert.equal(weightedMedian([{ v: 1, w: 1 }, { v: 2, w: 1 }, { v: 100, w: 1 }]), 2);
  assert.equal(weightedMedian([{ v: 10, w: 3 }, { v: 20, w: 1 }]), 10);
});

const tcgdexPricing = {
  cardmarket: { updated: new Date(Date.now() - 86400e3).toISOString(), unit: 'EUR', idProduct: 1, avg: 50, low: 30, trend: 52, avg1: 49, avg7: 51, avg30: 48, 'avg-holo': 80, 'low-holo': 60, 'trend-holo': 85, 'avg1-holo': 82, 'avg7-holo': 83, 'avg30-holo': 79 },
  tcgplayer: { updated: new Date().toISOString(), unit: 'USD', holofoil: { lowPrice: 45, midPrice: 60, highPrice: 120, marketPrice: 57, directLowPrice: null }, 'reverse-holofoil': { lowPrice: 70, midPrice: 90, highPrice: 150, marketPrice: 92 } },
};

test('Preise aus TCGdex werden normalisiert und kombiniert', () => {
  const p = fromTcgdex(tcgdexPricing);
  assert.equal(p.cardmarket.base.trend, 52);
  assert.equal(p.cardmarket.foil.trend, 85);
  assert.equal(p.tcgplayer.variants.reverseholofoil.market, 92);
  const e = estimate(p, { variant: 'holo', usdEur: 0.9 });
  assert.ok(e.value >= 48 && e.value <= 53, 'Wert ' + e.value);
  assert.equal(e.level, 'hoch');
  const r = estimate(p, { variant: 'reverse', usdEur: 0.9 });
  assert.ok(r.value >= 79 && r.value <= 86, 'Reverse ' + r.value);
  const c = estimate(p, { variant: 'holo', usdEur: 0.9, conditionFactor: 0.5 });
  assert.ok(Math.abs(c.value - e.value / 2) < 0.02);
  const b = estimate(p, { variant: 'holo', usdEur: 0.9, basis: 'cm-low' });
  assert.equal(b.value, 30);
});

test('Verlässlichkeit sinkt bei Abweichungen und alten Daten', () => {
  const p = fromTcgdex({ cardmarket: { updated: new Date(Date.now() - 40 * 86400e3).toISOString(), avg: 5, trend: 20, avg30: 4, avg7: 6 } });
  const e = estimate(p, { variant: 'normal' });
  assert.equal(e.level, 'niedrig');
  assert.ok(e.notes.length >= 2);
  const none = estimate({ cardmarket: null, tcgplayer: null }, {});
  assert.equal(none.value, null);
});

test('pokemontcg.io-Format und Zusammenführung', () => {
  const pt = fromPokemonTcg({
    cardmarket: { url: 'https://prices.pokemontcg.io/cardmarket/x', updatedAt: '2026/12/12', prices: { averageSellPrice: 51, lowPrice: 31, trendPrice: 53, avg30: 47, reverseHoloTrend: 84 } },
    tcgplayer: { url: 'https://prices.pokemontcg.io/tcgplayer/x', updatedAt: '2026/12/12', prices: { holofoil: { low: 44, mid: 59, high: 110, market: 56 }, '1stEditionHolofoil': { market: 900 } } },
  });
  assert.equal(pt.tcgplayer.variants['1steditionholofoil'].market, 900);
  const m = mergePrices(fromTcgdex(tcgdexPricing), pt);
  assert.ok(m.cardmarket.url);
  assert.ok(m.tcgplayer.variants['1steditionholofoil']);
  const fe = estimate(m, { variant: 'firstEdition', usdEur: 1 });
  assert.ok(fe.value > 100, '1. Edition gewichtet TCGplayer: ' + fe.value);
  assert.deepEqual(availableVariants({ variants: { holo: true, reverse: true }, prices: m }).sort(), ['firstEdition', 'holo', 'reverse']);
});

test('Kandidatensuche über Nummer und Gesamtzahl', async () => {
  const api = {
    setIdOf: (id) => id.replace(/-[^-]+$/, ''),
    tcgdexSets: async () => [
      { id: 'sv03.5', name: '151', official: 165 },
      { id: 'xx1', name: 'Anderes Set', official: 165 },
      { id: 'base1', name: 'Grundset', official: 102 },
    ],
    tcgdexSet: async (lang, id) =>
      ({
        'sv03.5': { id: 'sv03.5', name: '151', official: 165, abbr: 'MEW', cards: [{ id: 'sv03.5-006', localId: '006', name: 'Glurak-ex' }, { id: 'sv03.5-025', localId: '025', name: 'Pikachu' }] },
        xx1: { id: 'xx1', name: 'Anderes Set', official: 165, cards: [{ id: 'xx1-6', localId: '6', name: 'Rattfratz' }] },
      })[id],
    tcgdexSearch: async () => [],
    tcgdexByLocalId: async () => [],
  };
  const text = 'Phase 2 Glurak ex KP 330\nMEW DE 006/165';
  const info = parseOcr(text);
  const c = await findCandidates(info, { name: 'Phase 2 Glurak ex KP 330', all: text }, 'de', api);
  assert.equal(c[0].id, 'sv03.5-006');
  assert.ok(c[0].reasons.includes('Set-Kürzel'));
  assert.equal(c[1].id, 'xx1-6');
  assert.equal(verdict(c), 'sure');
});

test('Lokales Datum', () => {
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
});

test('Set-Kürzel wird nicht als Name gelesen, Bindestrich-Namen schon', () => {
  const info = parseOcr('Phase 2 Glurak-ex KP 330\nMEW DE 006/165', 'Phase 2 Glurak-ex KP 330');
  assert.equal(info.names[0].id, 6);
  assert.ok(!info.names.some((n) => n.id === 151));
  assert.equal(findNames('Basis Ho-Oh')[0]?.id, 250);
  assert.equal(findNames('Porygon-Z')[0]?.id, 474);
});

test('Zusatz und führende Null unterscheiden Neuauflagen', async () => {
  const info = parseOcr('Phase 2 Glurak-ex KP 330\n006/165', 'Phase 2 Glurak-ex KP 330');
  assert.equal(info.suffix, 'ex');
  assert.equal(info.numbers[0].padded, true);
  const api = {
    setIdOf: (id) => id.replace(/-[^-]+$/, ''),
    tcgdexSets: async () => [{ id: 'ecard1', name: 'Expedition', official: 165 }, { id: 'sv03.5', name: '151', official: 165 }],
    tcgdexSet: async (l, id) => ({
      ecard1: { id: 'ecard1', name: 'Expedition', official: 165, releaseDate: '2002-09-15', cards: [{ id: 'ecard1-6', localId: '6', name: 'Glurak' }] },
      'sv03.5': { id: 'sv03.5', name: '151', official: 165, releaseDate: '2023-09-22', cards: [{ id: 'sv03.5-006', localId: '006', name: 'Glurak-ex' }] },
    })[id],
    tcgdexSearch: async () => [], tcgdexByLocalId: async () => [],
  };
  const c = await findCandidates(info, { name: 'Phase 2 Glurak-ex KP 330', all: 'Phase 2 Glurak-ex KP 330\n006/165' }, 'en', api);
  assert.equal(c[0].id, 'sv03.5-006');
  assert.ok(c[0].score - c[1].score >= 12, `Abstand ${c[0].score - c[1].score}`);
  const old = parseOcr('Glurak\n6/165 ©2002', 'Glurak');
  const c2 = await findCandidates(old, { name: 'Glurak', all: 'Glurak 6/165' }, 'en', api);
  assert.equal(c2[0].id, 'ecard1-6');
});

test('Hauptquelle hat Vorrang, falsche Zweitquelle senkt Verlässlichkeit', () => {
  const main = fromTcgdex({ cardmarket: { updated: new Date().toISOString(), avg: 0.12, low: 0.02, trend: 0.1, avg7: 0.11, avg30: 0.12 }, tcgplayer: { updated: new Date().toISOString(), normal: { lowPrice: 0.02, midPrice: 0.25, marketPrice: 0.12 } } });
  const wrong = fromPokemonTcg({ cardmarket: { updatedAt: '2026/12/12', prices: { trendPrice: 140, avg30: 84, averageSellPrice: 120 } } });
  const m = mergePrices(main, wrong);
  assert.equal(m.cardmarket.base.trend, 0.1);
  const e = estimate(m, { variant: 'normal', usdEur: 0.92 });
  assert.ok(e.value < 0.2, 'Wert ' + e.value);
  assert.ok(e.notes.some((n) => /weichen stark ab/.test(n)));
});

test('Kamera-Lesefehler: Seltenheitssymbol, fehlender Schrägstrich, ex-Logo, Vorentwicklung', () => {
  assert.deepEqual(parseOcr('Rückzug %* 1/1140 u”').numbers.map((n) => [n.num, n.total]), [['1', '114']]);
  assert.deepEqual(parseOcr('& F 123172').numbers.map((n) => [n.num, n.total]), [['123', '172']]);
  assert.equal(parseOcr('©2023 Pokemon').numbers.length, 0);
  const ex = parseOcr('gas Eisenblatt@X 20.8', 'gas Eisenblatt@X 20.8');
  assert.equal(ex.names[0].name, 'Eisenblatt');
  assert.equal(ex.suffix, 'ex');
  const base = 'other 5 Evolves from Charmeleon Put Charizard on the Stage | card\n| 5 CoN Charizard 120 HP';
  assert.deepEqual(parseOcr(base, base).names.map((n) => n.name), ['Charizard']);
  const de = 'Phase 2 Entwickelt sich aus Glutexo\nGlurak KP 180';
  assert.equal(parseOcr(de, de).names[0].name, 'Glurak');
});
