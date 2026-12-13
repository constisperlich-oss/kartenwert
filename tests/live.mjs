// Live-Abdeckungstest gegen die echten APIs (braucht Internet):
//   NODE_USE_ENV_PROXY=1 node tests/live.mjs [anzahlProSet] [sprache]
// Nimmt zufällige Karten aus Sets aller Epochen, baut daraus einen „gelesenen“ Text
// (Name + aufgedruckte Nummer wie auf der Karte) und prüft, ob die Erkennung die richtige Karte findet.
import { readFileSync } from 'node:fs';
import * as api from '../js/api.js';
import { parseOcr, setNames, findCandidates, verdict } from '../js/recognize.js';
import { estimate } from '../js/pricing.js';

setNames(JSON.parse(readFileSync(new URL('../data/pokemon-names.json', import.meta.url), 'utf8')));
const PER = +process.argv[2] || 3;
const LANG = process.argv[3] || 'de';

// [setId, Druckformat]  n = Nummer, t = Gesamtzahl
const SETS = [
  ['base1', 'num'], ['base2', 'num'], ['gym1', 'num'], ['neo1', 'num'], ['lc', 'num'], ['ecard2', 'num'], ['ex10', 'num'], ['ex13', 'num'],
  ['dp1', 'num'], ['pl1', 'num'], ['pl4', 'sub:AR:9'], ['pl1', 'sub:SH:6'], ['hgss1', 'num'], ['col1', 'sub:SL:11'], ['bw1', 'num'], ['g1', 'num'],
  ['xy1', 'num'], ['sm1', 'num'], ['sma', 'sub:SV:94'], ['sm115', 'num'], ['swsh1', 'pad3'], ['swsh4.5sv', 'sub:SV:122'], ['swsh9tg', 'sub:TG:30'],
  ['swsh12.5gg', 'sub:GG:70'], ['cel25', 'pad3'], ['sv03.5', 'pad3'], ['sv08', 'pad3'], ['me01', 'pad3'],
  ['basep', 'loose'], ['dpp', 'loose'], ['bwp', 'loose'], ['xyp', 'loose'], ['smp', 'loose'], ['swshp', 'loose'], ['svp', 'svp'], ['mep', 'mep'],
  ['pop5', 'num'], ['2021swsh', 'num'], ['tk-xy-sy', 'num'],
];

function printed(card, set, fmt) {
  const id = card.localId;
  if (fmt === 'num') return `${parseInt(id, 10) || id}/${set.official}`;
  if (fmt === 'pad3') return `${id}/${String(set.official).padStart(3, '0')}`;
  if (fmt.startsWith('sub:')) {
    const [, pre, cnt] = fmt.split(':');
    return /^[A-Z]/.test(id) ? `${id}/${pre}${cnt}` : `${parseInt(id, 10)}/${set.official}`;
  }
  if (/^H\d+$/.test(id)) return `${id}/H32`; // Aquapolis/Skyridge Holo-Unterserie
  if (/^RC\d+$/.test(id)) return `${id}/RC32`; // Generations Radiant Collection
  if (/^SH\d+$/.test(id)) return id; // Platin-Shiny: nur „SH5“
  if (fmt === 'svp') return `SVP DE ${id}`;
  if (fmt === 'mep') return `MEP DE ${id}`;
  if (fmt === 'loose') return /^\d+$/.test(id) ? `${id}` : id;
  return id;
}

const pick = (arr, n) => [...arr].sort(() => Math.random() - 0.5).slice(0, n);
let ok = 0, total = 0, priced = 0, sure = 0;
const fails = [];
const t0 = Date.now();

const de = await api.tcgdexSets(LANG);
for (const [sid, fmt] of SETS) {
  const inLang = de.some((s) => s.id === sid);
  const l = inLang ? LANG : 'en';
  const set = await api.tcgdexSet(l, sid).catch(() => null);
  if (!set) { console.log(`– ${sid}: Set nicht gefunden`); continue; }
  const cards = set.cards.filter((c) => !/[ab]$/.test(c.localId) && c.localId !== 'Museum');
  for (const c of pick(cards, PER)) {
    total++;
    const nameLine = `Basis\n${c.name}`;
    const text = `${nameLine}\n${printed(c, set, fmt)}`;
    const info = parseOcr(text, nameLine);
    let cands = [];
    try {
      cands = await findCandidates(info, { name: nameLine, all: text }, LANG, api);
    } catch (e) {
      fails.push(`${c.id} FEHLER ${e.message}`);
      continue;
    }
    const top = cands[0];
    // gleiche Karte in anderer Sprache/ID-Schreibweise zählt nicht – exakte ID verlangt
    const hit = top && top.id === c.id;
    // gleichwertig: identischer Name + Nummer in anderem Set mit gleicher Punktzahl (echte Neuauflage) → als mehrdeutig werten
    if (hit) {
      ok++;
      if (verdict(cands) === 'sure') sure++;
      const full = await api.getFullCard(top.lang, top.id, { withPtcg: false }).catch((e) => { fails.push(`  (Ladefehler) ${c.id} ${e.message}`); return null; });
      if (full && (full.prices.cardmarket || full.prices.tcgplayer)) priced++;
      else {
        // zweite Quelle versuchen
        if (full) await api.enrichPtcg(full).catch(() => null);
        if (full?.ptcgPrices && (full.ptcgPrices.cardmarket || full.ptcgPrices.tcgplayer)) priced++;
        else fails.push(`  (kein Preis) ${c.id} ${c.name}`);
      }
    } else {
      const pos = cands.findIndex((x) => x.id === c.id);
      fails.push(`${c.id} „${c.name}“ [${printed(c, set, fmt)}] → ${top ? top.id + ' ' + top.name + ' (' + Math.round(top.score) + ')' : 'nichts'}${pos > 0 ? ` – richtige Karte auf Platz ${pos + 1}` : ''}`);
    }
  }
  process.stdout.write(`${sid} `);
}
console.log(`\n\nErkannt (Platz 1): ${ok}/${total}  · davon „sicher“: ${sure}  · mit Preis: ${priced}/${ok}  · ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (fails.length) console.log('Abweichungen:\n' + fails.join('\n'));

// Stichprobe Preise
const ch = await api.getFullCard('de', 'base1-4', { withPtcg: true });
for (const v of ['holo', 'firstEdition']) {
  const e = estimate(api.pricesFor(ch, v), { variant: v, usdEur: 0.92 });
  console.log(`Preis ${ch.name} (${v}): ${e.value} € [${e.low}–${e.high}] Verlässlichkeit ${e.level} ${e.score} – ${e.notes.join(' ')}`);
}
