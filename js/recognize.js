// Kartenerkennung: OCR-Text auswerten und passende Karten in der Datenbank finden
import { norm, normNum, similarity, nameScore } from './util.js';

// ---------------- Namensliste ----------------
let NAMES = null; // [[id, de, en, fr], ...]
let NAME_INDEX = null; // [{id, n (normalisiert), raw, lang}]

export function setNames(list) {
  NAMES = list;
  NAME_INDEX = [];
  for (const [id, de, en, fr] of list) {
    const seen = new Set();
    for (const [raw, lang] of [[de, 'de'], [en, 'en'], [fr, 'fr']]) {
      const n = norm(raw);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      NAME_INDEX.push({ id, n, raw, lang });
    }
  }
}
export async function loadNames(url = 'data/pokemon-names.json') {
  if (NAMES) return NAMES;
  const r = await fetch(url);
  setNames(await r.json());
  return NAMES;
}
export const speciesById = (id) => NAMES?.find((x) => x[0] === id) || null;

// ---------------- Parser ----------------

const DIGITISH = { O: '0', o: '0', Q: '0', D: '0', l: '1', I: '1', i: '1', '|': '1', '!': '1', L: '1', Z: '2', z: '2', S: '5', s: '5', B: '8', G: '6', g: '9', T: '7' };
const fixDigits = (s) => s.replace(/[OoQDlIi|!LZzSsBGgT]/g, (c) => DIGITISH[c] ?? c);
// Präfixe von Unter-Sets mit eigener Zählung: TG05/TG30, GG12/GG70, SV45/SV94, RC5/RC32, SL3/SL11, AR4/AR9, H12/H32, SH4/SH6
const SUB_PREFIXES = ['TG', 'GG', 'SV', 'RC', 'SL', 'AR', 'SH', 'H', 'CC'];
// Nummern ohne Gesamtzahl (Promos & Unter-Sets): SWSH050, SM60, XY120, BW45, DP05, HGSS18, SVP 045, MEP 012
const LOOSE_PREFIXES = ['SWSH', 'HGSS', 'SVP', 'MEP', 'SM', 'XY', 'BW', 'DP', 'TG', 'GG', 'RC', 'SL', 'AR', 'SH'];
const LANG_CODES = 'DE|EN|FR|IT|ES|PT|NL|PL|JP|JA';
const STOPWORDS = new Set(['basis', 'phase', 'stage', 'trainer', 'item', 'unterstutzer', 'unterstützer', 'supporter', 'pokemon', 'pokémon', 'energie', 'energy', 'stadion', 'stadium', 'tool', 'ausrustung', 'ausrüstung', 'entwickelt', 'evolves', 'from', 'aus', 'basic', 'item', 'gegenstand', 'spezial', 'special', 'level', 'legende', 'restored', 'regel', 'rule', 'mega', 'tera']);

/** Zieht aus dem OCR-Text: Kartennummern, Set-Kürzel, KP, Promo-Nummern, Jahr und Namen */
export function parseOcr(text, nameText = null) {
  const t = String(text || '').replace(/[“”„]/g, '"').replace(/[⁄∕／]/g, '/');
  const numbers = [];
  const pushNum = (num, total, conf, raw) => {
    const n = normNum(num), tt = normNum(total);
    if (!n || !tt) return;
    if (numbers.some((x) => x.num === n && x.total === tt)) return;
    numbers.push({ num: n, total: tt, conf, raw });
  };

  // 1) Mit Präfix auf beiden Seiten (gleicher Präfix): TG05/TG30, SV001/SV122, AR4/AR9 …
  for (const m of t.matchAll(/\b([A-Z]{1,2})\s?([0-9OoIl|]{1,3})\s*[/|\\]\s*([A-Z]{1,2})\s?([0-9OoIl|]{1,3})\b/gi)) {
    const p1 = m[1].toUpperCase(), p2 = m[3].toUpperCase();
    if (p1 !== p2 || !SUB_PREFIXES.includes(p1)) continue;
    const a = fixDigits(m[2]), b = fixDigits(m[4]);
    if (/^\d+$/.test(a) && /^\d+$/.test(b)) pushNum(p1 + a, p2 + b, 0.95, m[0]);
  }
  // 2) Normal: 025/165, 4/102, auch mit OCR-Verwechslungen
  for (const m of t.matchAll(/(?:^|[^A-Za-z0-9])([0-9OoQDIlSBZ]{1,3})\s{0,2}[/\\|]\s{0,2}([0-9OoQDIlSBZ]{2,4})(?![0-9])/g)) {
    // 4 Stellen: Seltenheitssymbol (●, ◆, ★) als Ziffer gelesen → "1/1140" = 1/114
    const a = fixDigits(m[1]), b = fixDigits(m[2]).slice(0, 3);
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) continue;
    const na = +a, nb = +b;
    if (nb < 5 || nb > 400 || na < 1 || na > nb + 150) continue;
    const digitsOnly = /^\d+$/.test(m[1]) && /^\d+$/.test(m[2]);
    pushNum(a, b, digitsOnly ? 0.9 : 0.7, m[0]);
    // führende Null ("006/165") druckt man erst seit Schwert & Schild (2020)
    const last = numbers[numbers.length - 1];
    if (last && last.num === normNum(a)) last.padded = a.length === 3 && a.startsWith('0');
  }
  // 3) Schrägstrich als "1"/"l"/"I" gelesen: 0251165 bzw. 025l165 (moderne Karten: immer 3+3 Ziffern)
  if (!numbers.length) {
    for (const m of t.matchAll(/(?:^|[^0-9])(\d{3})[1lI|](\d{3})(?![0-9])/g)) {
      const na = +m[1], nb = +m[2];
      if (nb >= 10 && nb <= 400 && na >= 1 && na <= nb + 150) pushNum(m[1], m[2], 0.5, m[0]);
    }
  }

  // 4) Schrägstrich ganz verschluckt: "123172" → 123/172 (nur moderne 3+3-Ziffern, geringe Sicherheit)
  if (!numbers.length) {
    for (const m of t.matchAll(/(?:^|[^0-9])(\d{3})(\d{3})(?![0-9])/g)) {
      const na = +m[1], nb = +m[2];
      if (nb >= 60 && nb <= 300 && na >= 1 && na <= nb + 150 && !/^(19|20)\d\d/.test(m[1] + m[2])) pushNum(m[1], m[2], 0.4, m[0]);
    }
  }

  // Nummern ohne Gesamtzahl (Promos, Unter-Sets)
  const promos = [];
  const loose = new RegExp(`\\b(${LOOSE_PREFIXES.join('|')})\\s?(?:(?:${LANG_CODES})\\s?)?([0-9OoIl]{1,3})\\b(?!\\s*[/|\\\\])`, 'g');
  for (const m of t.matchAll(loose)) {
    const n = fixDigits(m[2]);
    if (!/^\d+$/.test(n) || +n === 0) continue;
    const prefix = m[1].toUpperCase();
    if (numbers.some((x) => x.num === prefix + parseInt(n, 10))) continue;
    if (!promos.some((p) => p.prefix === prefix && p.num === String(parseInt(n, 10)))) promos.push({ prefix, num: String(parseInt(n, 10)), digits: n.length });
  }

  // Set-Kürzel mit Sprachcode: "PAR DE 025/182", "SVI EN"
  let setCode = null, cardLang = null;
  const sc = t.match(new RegExp(`\\b([A-Z][A-Z0-9]{2})\\s?(${LANG_CODES})\\b`));
  if (sc && !['SVP', 'MEP'].includes(sc[1])) setCode = sc[1];
  if (sc) cardLang = sc[2] === 'JP' ? 'ja' : sc[2].toLowerCase();

  // KP / HP
  let hp = null;
  const hm = t.match(/\b(?:KP|HP|PV|PS|PC)\s?([0-9OoIl]{2,3})\b/) || t.match(/\b([0-9OoIl]{2,3})\s?(?:KP|HP|PV|PS|PC)\b/);
  if (hm) {
    const v = parseInt(fixDigits(hm[1]), 10);
    if (v >= 30 && v <= 400 && v % 10 === 0) hp = v;
  }

  // Copyright-Jahr (hilft bei Neuauflagen mit gleicher Nummer)
  const years = [...t.matchAll(/(?:^|[^0-9])((?:199[5-9])|(?:20[0-3]\d))(?![0-9])/g)].map((m) => +m[1]).filter((y) => y <= new Date().getFullYear() + 1);
  const year = years.length ? Math.max(...years) : null;

  // Namen bevorzugt aus dem Namensbereich; Set-Kürzel ("MEW DE") und reine Großbuchstaben-Kürzel ignorieren
  const clean = (x) =>
    String(x || '')
      .replace(/\b(?:entwickelt\s+sich\s+aus|evolves\s+from|[ée]volution\s+de|put|lege)\s+[A-Za-zÀ-ÿß'\-]+/gi, ' ')
      .replace(new RegExp(`\\b[A-Z][A-Z0-9]{2}\\s?(${LANG_CODES})\\b`, 'g'), ' ')
      .replace(/\b[A-Z]{2,4}\b/g, ' ');
  let names = nameText ? findNames(clean(nameText)) : [];
  if (!names.length) names = findNames(clean(t));
  // Wörter für die Namenssuche bei Trainer-/Energiekarten
  const nameWords = [...new Set(clean(nameText ?? t.split('\n').slice(0, 3).join(' '))
    .split(/[^A-Za-zÀ-ÿß'\-]+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w.toLowerCase()) && /[a-zäöü]/.test(w)))]
    .sort((a, b) => b.length - a.length)
    .slice(0, 2);
  // Einzeln stehende Nummer unten (z. B. Wizards-Promos mit Nummer im Stern)
  const tail = t.split('\n').filter((x) => x.trim()).slice(-2).join(' ');
  const lone = numbers.length || promos.length ? [] : [...tail.matchAll(/(?:^|\s)(\d{1,3})(?=\s|$)/g)].map((m) => String(parseInt(m[1], 10))).filter((n) => +n > 0);
  const nt = nameText ?? t;
  let suffix = nt.match(/(?:^|[\s\-])(VMAX|VSTAR|V-UNION|GX|EX|ex|V|BREAK|LV\.?\s?X)(?=$|[\s\d])/m)?.[1]?.toLowerCase().replace(/[\s.]/g, '') || null;
  if (!suffix && /[A-Za-zäöüß][(\s]?[@€©®][XYZxyz×K]/.test(nt)) suffix = 'ex';
  return { numbers, promos, setCode, cardLang, hp, year, names, nameWords, lone, suffix };
}

/** Pokémon-Namen im Text finden (unscharf) */
export function findNames(text, max = 4) {
  if (!NAME_INDEX) return [];
  const words = String(text).split(/[^A-Za-zÀ-ÿß'.♀♂]+/).filter(Boolean);
  const tokens = new Set();
  for (let i = 0; i < words.length; i++) {
    if (words[i].length >= 3) tokens.add(norm(words[i]));
    if (i + 1 < words.length) tokens.add(norm(words[i] + words[i + 1]));
  }
  const found = new Map();
  for (const tok of tokens) {
    if (tok.length < 3) continue;
    for (const e of NAME_INDEX) {
      if (Math.abs(e.n.length - tok.length) > 2) continue;
      let s;
      if (e.n === tok) s = 1;
      else if (e.n.length <= 4) continue;
      else s = similarity(e.n, tok);
      const min = e.n.length >= 8 ? 0.78 : 0.82;
      if (s >= min) {
        const score = s + Math.min(e.n.length, 10) / 100;
        const prev = found.get(e.id);
        if (!prev || prev.score < score) found.set(e.id, { id: e.id, name: e.raw, lang: e.lang, score, sim: s });
      }
    }
  }
  return [...found.values()].sort((a, b) => b.score - a.score).slice(0, max);
}

// ---------------- Kandidatensuche ----------------

const padVariants = (prefix, digits) => {
  const n = String(parseInt(digits, 10));
  return [...new Set([prefix + n, prefix + n.padStart(2, '0'), prefix + n.padStart(3, '0')])];
};
// Feste Promo-Sets, deren Karten-IDs nur Ziffern haben (SVP 045 → svp-045)
const PROMO_SETS = { SVP: 'svp', MEP: 'mep' };

/**
 * Sucht passende Karten.
 * @param info Ergebnis von parseOcr
 * @param texts {name, all} OCR-Texte für den Namensvergleich
 * @param lang bevorzugte Kartensprache; Sets, die es darin nicht gibt, werden auf Englisch gesucht
 * @param api {tcgdexSets, tcgdexSet, tcgdexSearch, tcgdexByLocalId, setIdOf, ptcgCandidates?}
 */
export async function findCandidates(info, texts, lang, api, { onStatus } = {}) {
  const [setsL, setsE] = await Promise.all([
    api.tcgdexSets(lang).catch(() => []),
    lang !== 'en' ? api.tcgdexSets('en').catch(() => []) : Promise.resolve([]),
  ]);
  const setMap = new Map();
  for (const s of setsE) setMap.set(s.id, { ...s, lang: 'en' });
  for (const s of setsL) setMap.set(s.id, { ...s, lang });
  if (!setMap.size) throw new Error('Kartendatenbank nicht erreichbar – bitte Internetverbindung prüfen.');
  const sets = [...setMap.values()];
  const cands = new Map();
  const speciesNames = info.names.map((n) => speciesById(n.id)).filter(Boolean);
  const langs = lang !== 'en' ? [lang, 'en'] : ['en'];

  const nameSim = (cardName) => {
    let s = Math.max(nameScore(cardName, texts.name || ''), 0.9 * nameScore(cardName, texts.all || ''));
    const cn = norm(cardName);
    for (const sp of speciesNames) {
      for (const nm of sp.slice(1)) {
        const nn = norm(nm);
        if (nn && nn.length >= 3 && cn.includes(nn)) s = Math.max(s, 0.95);
      }
    }
    return s;
  };
  const add = (c, set, base, why) => {
    const ns = nameSim(c.name);
    let score = base + ns * 35;
    const reasons = [...why];
    if (ns >= 0.8) reasons.push('Name');
    // Ein sicher gelesener Pokémon-Name passt gar nicht → Nummer vermutlich falsch gelesen
    else if (speciesNames.length && info.names[0]?.sim >= 0.9 && ns < 0.45) score -= 10;
    const abbr = String(set?.abbr || '').toUpperCase().split(':')[0];
    if (info.setCode && abbr && abbr === info.setCode) {
      score += 12;
      reasons.push('Set-Kürzel');
    }
    // Namenszusatz (ex, GX, V, VMAX …) vergleichen
    const cs = String(c.name).match(/(?:^|[\s\-])(VMAX|VSTAR|V-UNION|GX|EX|ex|V|BREAK|LV\.?\s?X)$/)?.[1]?.toLowerCase().replace(/[\s.]/g, '') || null;
    if (cs && info.suffix === cs) score += 6;
    else if (cs && info.suffix && info.suffix !== cs) score -= 8;
    else if (!cs && info.suffix) score -= 8;
    else if (cs && !info.suffix) score -= 2;
    // Nummer mit führender Null → moderne Karte
    const nmHit = info.numbers.find((x) => x.num === normNum(c.localId));
    if (nmHit && set?.releaseDate) {
      const y = +String(set.releaseDate).slice(0, 4);
      if (nmHit.padded && y < 2019) score -= 10;
      else if (nmHit.padded === false && /^\d+$/.test(c.localId) && y >= 2020 && c.localId.length >= 3) score -= 4;
    }
    if (info.year && set?.releaseDate) {
      const y = +String(set.releaseDate).slice(0, 4);
      if (Math.abs(y - info.year) <= 1) {
        score += 6;
        reasons.push('Jahr');
      } else if (y > info.year + 1) score -= 12; // Set erschien nach dem gedruckten Jahr → unmöglich
      else if (y < info.year - 2) score -= 6; // Karte wurde später neu gedruckt
    }
    const prev = cands.get(c.id);
    if (!prev || prev.score < score) {
      cands.set(c.id, {
        id: c.id,
        lang: c.lang || set?.lang || lang,
        localId: c.localId,
        name: c.name,
        image: c.image,
        setId: set?.id || api.setIdOf(c.id),
        setName: set?.name || '',
        setTotal: set?.official ?? null,
        setLogo: set?.logo || null,
        score,
        nameSim: ns,
        reasons,
      });
    }
  };
  // Karten mit bestimmter localId in allen Sets suchen (Sprache, dann Englisch)
  const byLocalId = async (ids) => {
    const out = [];
    const seen = new Set();
    for (const l of langs) {
      for (const v of ids) {
        const list = await api.tcgdexByLocalId(l, v).catch(() => []);
        for (const c of list) {
          if (seen.has(c.id)) continue;
          seen.add(c.id);
          out.push({ ...c, lang: l });
        }
      }
      if (out.length) break;
    }
    return out;
  };

  // 1) Nummer + Gesamtzahl
  for (const nm of info.numbers.slice(0, 3)) {
    if (/^\d+$/.test(nm.total)) {
      const total = +nm.total;
      const matching = sets.filter((s) => s.official === total).slice(-16);
      onStatus?.(`Suche Karte ${nm.num}/${nm.total}${matching.length ? ` in ${matching.length} Set${matching.length > 1 ? 's' : ''}` : ''} …`);
      const details = await Promise.all(matching.map((s) => api.tcgdexSet(s.lang, s.id).then((d) => d && { ...d, lang: s.lang }).catch(() => null)));
      let hit = false;
      for (const sd of details) {
        if (!sd) continue;
        for (const c of sd.cards.filter((x) => normNum(x.localId) === nm.num || normNum(x.localId).replace(/[A-Z]$/, '') === nm.num)) {
          add({ ...c, lang: sd.lang }, sd, 50 * nm.conf + 5, ['Nummer']);
          hit = true;
        }
      }
      if (!hit) {
        // Gesamtzahl evtl. falsch gelesen → nur über die Nummer suchen
        const list = await byLocalId(padVariants('', nm.num));
        for (const c of list.slice(0, 200)) add(c, setMap.get(api.setIdOf(c.id)), 22 * nm.conf, ['Nummer']);
      }
    } else {
      // Präfix-Nummern (TG/GG/SV/RC/SL/AR/H …): über localId in allen Sets suchen
      const m = nm.num.match(/^([A-Z]+)(\d+)$/);
      const mt = nm.total.match(/^([A-Z]+)(\d+)$/);
      if (!m) continue;
      onStatus?.(`Suche Karte ${nm.num}/${nm.total} …`);
      const list = await byLocalId(padVariants(m[1], m[2]));
      for (const c of list) {
        const set = setMap.get(api.setIdOf(c.id));
        const subCount = set && mt && (set.official === +mt[2] || set.total === +mt[2] || set.total - set.official === +mt[2]);
        add(c, set, 45 * nm.conf + (subCount ? 8 : 0), subCount ? ['Nummer', 'Anzahl'] : ['Nummer']);
      }
    }
  }

  // 2) Nummern ohne Gesamtzahl (Promos, Unter-Sets)
  for (const p of info.promos.slice(0, 2)) {
    onStatus?.(`Suche Promo-Karte ${p.prefix} ${p.num} …`);
    if (PROMO_SETS[p.prefix]) {
      const set = setMap.get(PROMO_SETS[p.prefix]);
      if (!set) continue;
      const sd = await api.tcgdexSet(set.lang, set.id).catch(() => null);
      for (const c of sd?.cards.filter((x) => normNum(x.localId) === p.num) || []) add({ ...c, lang: set.lang }, sd, 42, ['Promo-Nummer']);
    } else {
      const list = await byLocalId(padVariants(p.prefix, p.num));
      for (const c of list) add(c, setMap.get(api.setIdOf(c.id)), 40, ['Promo-Nummer']);
    }
  }

  // 3) Name (wenn die Nummer nichts Eindeutiges ergab) – auch Trainer-/Energiekarten über Wörter
  const bestNow = () => Math.max(0, ...[...cands.values()].map((c) => c.score));
  if (bestNow() < 75) {
    const queries = [];
    for (const n of info.names.slice(0, 2)) {
      const sp = speciesById(n.id);
      for (const l of langs) {
        const q = sp ? (l === 'en' ? sp[2] : l === 'fr' ? sp[3] : l === 'de' ? sp[1] : n.name) : n.name;
        if (q) queries.push([l, q]);
      }
    }
    if (!info.names.length) for (const w of info.nameWords || []) for (const l of langs) queries.push([l, w]);
    const seenQ = new Set();
    for (const [l, q] of queries) {
      if (seenQ.has(l + q.toLowerCase())) continue;
      seenQ.add(l + q.toLowerCase());
      onStatus?.(`Suche nach „${q}“ …`);
      const list = await api.tcgdexSearch(l, q).catch(() => []);
      for (const c of list.slice(0, 250)) {
        const set = setMap.get(api.setIdOf(c.id));
        let base = 15;
        const why = [];
        const numHit = info.numbers.find((x) => x.num === normNum(c.localId));
        const promoHit = info.promos.find((p) => normNum(c.localId).replace(/^[A-Z]+/, '') === p.num);
        if (numHit) {
          base += 30;
          why.push('Nummer');
          if (set && String(set.official) === numHit.total) base += 10;
        } else if (promoHit) {
          base += 20;
          why.push('Promo-Nummer');
        } else if (info.lone?.includes(String(parseInt(c.localId, 10))) && /^\d+$/.test(c.localId)) {
          base += 15;
          why.push('Nummer');
        }
        add({ ...c, lang: l }, set, base, why);
      }
      if (bestNow() >= 80) break;
    }
  }

  // 4) Letzte Rückfallebene: pokemontcg.io (englische Datenbank)
  if (!cands.size && api.ptcgCandidates) {
    onStatus?.('Suche in zweiter Datenbank …');
    const list = await api.ptcgCandidates(info).catch(() => []);
    for (const c of list) add(c, { id: c.setId, name: c.setName, official: c.setTotal, lang: 'en' }, c.base, c.why);
  }

  const out = [...cands.values()].sort((a, b) => b.score - a.score);
  return out.slice(0, 24);
}

/** Wie sicher ist der beste Treffer? */
export function verdict(cands) {
  if (!cands.length) return 'none';
  const [a, b] = cands;
  if (a.score >= 80 && (!b || a.score - b.score >= 12)) return 'sure';
  if (a.score >= 60) return 'likely';
  return 'unsure';
}
