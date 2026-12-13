// Kartenwert – Hauptprogramm (Oberfläche)
import * as store from './store.js';
import * as api from './api.js';
import { estimate, VARIANTS, CONDITIONS, availableVariants, defaultVariant } from './pricing.js';
import { esc, eur, usd, pct, fmtDate, today, debounce, normNum, daysSince, norm } from './util.js';
import { parseOcr, loadNames, findCandidates, findNames, verdict, speciesById } from './recognize.js';
import { onOcrProgress, getWorker, readCard, readPhoto, toCanvas, ocr, prepRegion } from './ocr.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const S = () => store.getSettings();
const LANGS = { de: 'Deutsch', en: 'Englisch', fr: 'Französisch', it: 'Italienisch', es: 'Spanisch', pt: 'Portugiesisch', nl: 'Niederländisch', pl: 'Polnisch', ja: 'Japanisch', ko: 'Koreanisch', 'zh-tw': 'Chinesisch (trad.)' };

// ======================= Allgemein =======================

let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('on'), ms);
}

function ask(text, yes = 'OK') {
  return new Promise((res) => {
    const d = $('#dialog');
    $('#dialogText').textContent = text;
    $('#dialogYes').textContent = yes;
    d.hidden = false;
    $('#dialogYes').focus();
    const done = (v) => {
      d.hidden = true;
      $('#dialogYes').onclick = $('#dialogNo').onclick = null;
      res(v);
    };
    $('#dialogYes').onclick = () => done(true);
    $('#dialogNo').onclick = () => done(false);
  });
}

function setStatus(el, msg, err = false) {
  el.textContent = msg || '';
  el.classList.toggle('err', !!err);
}
function setProgress(el, frac) {
  el.hidden = frac == null;
  if (frac != null) el.firstElementChild.style.width = Math.round(frac * 100) + '%';
}

// Bild-URL: TCGdex-Basis (ohne Endung) oder volle URL
function imgSrc(image, q = 'low') {
  if (!image) return null;
  return /\.(png|jpe?g|webp)$/i.test(image) ? image : api.imgUrl(image, q);
}
function imgTag(image, alt, q = 'low', eager = false) {
  const src = imgSrc(image, q);
  if (!src) return `<div class="ph">${esc(alt)}</div>`;
  return `<img src="${esc(src)}" alt="${esc(alt)}" ${eager ? '' : 'loading="lazy"'} onerror="this.outerHTML='<div class=&quot;ph&quot;>'+this.alt.replace(/[<>&]/g,'')+'</div>'">`;
}

function estFor(prices, variant, condition = 'NM') {
  const s = S();
  return estimate(prices, { variant, usdEur: s.usdEur, basis: s.basis, conditionFactor: s.cond?.[condition] ?? 1 });
}
const levelTag = (e) => (e && e.value != null ? `<span class="tag ${e.level}">${e.level === 'hoch' ? 'verlässlich' : e.level === 'mittel' ? 'mittel' : 'unsicher'}</span>` : '');

// Karten dieser Sitzung zwischenspeichern
const cardMem = new Map();
async function loadCard(id, lang = S().lang, { ptcg = false } = {}) {
  const key = lang + ':' + id;
  let entry = cardMem.get(key);
  if (!entry || Date.now() - entry.t > 30 * 60e3) {
    entry = { t: Date.now(), p: api.getFullCard(lang, id, { withPtcg: false }) };
    cardMem.set(key, entry);
    entry.p.catch(() => cardMem.delete(key));
  }
  const card = await entry.p;
  if (card && ptcg && S().ptcg && !card.ptcgTried) {
    card.ptcgTried = true;
    try {
      await api.enrichPtcg(card);
    } catch (e) {
      card.ptcgError = e.message;
    }
  }
  return card;
}

// ======================= Navigation =======================

const VIEWS = ['scan', 'search', 'collection', 'board', 'settings'];
let current = null;
function route() {
  const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'scan';
  if (v !== 'scan') stopCamera();
  current = v;
  for (const x of VIEWS) $('#view-' + x).hidden = x !== v;
  $$('#nav a').forEach((a) => (a.dataset.view === v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  if (v === 'collection') renderCollection();
  if (v === 'board') renderBoard();
  if (v === 'settings') renderSettings();
  if (v === 'search') setTimeout(() => $('#searchInput').focus({ preventScroll: true }), 50);
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ======================= Scannen =======================

let stream = null;
let busy = false;
let autoTimer = null;
const video = $('#video');

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus($('#scanStatus'), 'Kamera nicht verfügbar. Die App muss über https geöffnet werden – alternativ „Foto wählen“ nutzen.', true);
    return;
  }
  const tries = [
    { video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false },
    { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
    { video: true, audio: false },
  ];
  let err;
  for (const c of tries) {
    try {
      stream = await navigator.mediaDevices.getUserMedia(c);
      break;
    } catch (e) {
      err = e;
      if (e.name === 'NotAllowedError') break;
    }
  }
  if (!stream) {
    const msg = err?.name === 'NotAllowedError' ? 'Kamerazugriff wurde verweigert. In den iPad-Einstellungen → Safari → Kamera erlauben.' : 'Kamera konnte nicht gestartet werden.';
    setStatus($('#scanStatus'), msg, true);
    return;
  }
  video.srcObject = stream;
  try {
    await video.play();
  } catch { /* iOS startet trotzdem */ }
  sizeCam();
  $('#camOff').hidden = true;
  $('#btnShot').disabled = false;
  $('#btnCamStop').hidden = false;
  const landscape = video.videoWidth > video.videoHeight;
  setStatus($('#scanStatus'), 'Karte in den Rahmen halten und „Erkennen“ tippen.' + (landscape && window.innerWidth > window.innerHeight ? ' Tipp: iPad hochkant halten – dann wird die Karte schärfer erfasst.' : ''));
  getWorker().catch(() => {}); // OCR im Hintergrund vorladen
  if ($('#autoScan').checked) scheduleAuto(800);
}

function stopCamera() {
  clearTimeout(autoTimer);
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  sizeCam();
  $('#camOff').hidden = false;
  $('#btnShot').disabled = true;
  $('#btnCamStop').hidden = true;
}

// Vorschau im Seitenverhältnis des Kamerabilds; der Rahmen nutzt möglichst viel davon,
// damit die Karte mit vielen Pixeln erfasst wird (Hochformat: Karte füllt ~70 % der Bildhöhe)
function sizeCam() {
  const cam = $('#cam');
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!stream || !vw || !vh) {
    cam.style.width = cam.style.height = cam.style.aspectRatio = '';
  } else {
    const ar = vw / vh;
    const maxW = cam.parentElement.clientWidth;
    const maxH = Math.max(280, window.innerHeight * (ar < 1 ? 0.66 : 0.6));
    let w = maxW, h = w / ar;
    if (h > maxH) { h = maxH; w = h * ar; }
    cam.style.aspectRatio = 'auto';
    cam.style.width = Math.round(w) + 'px';
    cam.style.height = Math.round(h) + 'px';
  }
  const W = cam.clientWidth, H = cam.clientHeight;
  const gh = Math.min(H * 0.9, (W * 0.94 * 88) / 63);
  const g = $('#camGuide');
  g.style.height = Math.round(gh) + 'px';
  g.style.width = Math.round((gh * 63) / 88) + 'px';
}
video.addEventListener('resize', sizeCam); // iOS: Drehen des iPads ändert das Videoformat
window.addEventListener('resize', () => requestAnimationFrame(sizeCam));

// Lage des Rahmens im Videobild (object-fit: cover beachten), in Videopixeln
function guideInVideo() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const box = $('#cam').getBoundingClientRect();
  const g = $('#camGuide').getBoundingClientRect();
  const scale = Math.max(box.width / vw, box.height / vh);
  const offX = (box.width - vw * scale) / 2, offY = (box.height - vh * scale) / 2;
  return { vw, vh, x: (g.left - box.left - offX) / scale, y: (g.top - box.top - offY) / scale, w: g.width / scale, h: g.height / scale };
}

// Rahmen-Ausschnitt aus dem Videobild
function grabGuide() {
  const r = guideInVideo();
  if (!r) return null;
  let { x: sx, y: sy, w: sw, h: sh } = r;
  // etwas Rand dazunehmen
  const mx = sw * 0.03, my = sh * 0.02;
  sx = Math.max(0, sx - mx); sy = Math.max(0, sy - my);
  sw = Math.min(r.vw - sx, sw + 2 * mx); sh = Math.min(r.vh - sy, sh + 2 * my);
  const c = document.createElement('canvas');
  c.width = Math.round(sw);
  c.height = Math.round(sh);
  c.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

onOcrProgress((m) => {
  if (!busy) return;
  if (m.status && m.status !== 'recognizing text' && m.progress != null) {
    setStatus($('#scanStatus'), `Texterkennung wird vorbereitet (einmalig) … ${Math.round(m.progress * 100)} %`);
  }
});

// Prüffunktionen für die mehrstufige Texterkennung
const ocrChecks = {
  hasName: (t) => {
    const i = parseOcr(t, t);
    return i.names.length > 0 || i.nameWords.length > 0;
  },
  hasNumber: (t) => {
    const i = parseOcr(t);
    return i.numbers.length > 0 || i.promos.length > 0;
  },
};

async function scanFrame({ auto = false } = {}) {
  if (busy) return;
  const canvas = grabGuide();
  if (!canvas) return;
  showCrop(canvas);
  try {
    await runRecognition(async (step) => {
      const r = await readCard(canvas, { onStep: step, quick: auto, ...ocrChecks });
      let info = parseOcr(r.nameText + '\n' + r.bottomText, r.nameText);
      const texts = { name: r.nameText, all: r.nameText + '\n' + r.bottomText };
      if (!auto && (!info.numbers.length || !info.names.length)) {
        // ganze Karte lesen: findet Namen/Nummern, die außerhalb der erwarteten Bereiche liegen
        step('Ganze Karte wird gelesen …');
        texts.all += '\n' + (await readFull(canvas));
        info = parseOcr(texts.all, r.nameText);
      }
      return { info, texts };
    }, { auto });
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function readFull(canvas) {
  const c = prepRegion(canvas, 0, 0, canvas.width, canvas.height, { targetW: 1400 });
  try {
    return await ocr(c, '11');
  } finally {
    c.width = c.height = 0;
  }
}

// Verkleinerte Vorschau des gelesenen Ausschnitts (zur Kontrolle: ist die Karte scharf und im Rahmen?)
function showCrop(canvas) {
  const el = $('#ocrCrop');
  if (!el) return;
  const s = Math.min(1, 160 / canvas.width);
  el.width = Math.round(canvas.width * s);
  el.height = Math.round(canvas.height * s);
  el.getContext('2d').drawImage(canvas, 0, 0, el.width, el.height);
}

async function scanPhoto(file) {
  if (busy) return;
  let bmp;
  try {
    bmp = await loadImage(file);
  } catch {
    setStatus($('#scanStatus'), 'Bild konnte nicht geöffnet werden.', true);
    return;
  }
  const canvas = toCanvas(bmp, 2600);
  const ratio = canvas.width / canvas.height;
  const looksLikeCard = Math.abs(ratio - 63 / 88) < 0.08;
  await runRecognition(async (step) => {
    if (looksLikeCard) {
      showCrop(canvas);
      const r = await readCard(canvas, { full: true, onStep: step, ...ocrChecks });
      const all = [r.nameText, r.bottomText, r.fullText].join('\n');
      return { info: parseOcr(all, r.nameText), texts: { name: r.nameText, all } };
    }
    const text = await readPhoto(canvas, { onStep: step });
    return { info: parseOcr(text), texts: { name: text.split('\n').slice(0, 6).join('\n'), all: text } };
  });
}

function loadImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = url;
  });
}

let lastAutoId = null;
async function runRecognition(read, { auto = false } = {}) {
  busy = true;
  const st = $('#scanStatus');
  $('#camGuide').classList.add('busy');
  $('#btnShot').disabled = true;
  try {
    const { info, texts } = await read((msg) => setStatus(st, msg));
    if (window.__kw) window.__kw.last = { info, texts };
    renderOcrInfo(info);
    $('#ocrRaw').textContent = (texts.all || '').replace(/\n{2,}/g, '\n').trim().slice(0, 1500) || '(kein Text)';
    $('#ocrDebug').hidden = false;
    if (!info.numbers.length && !info.names.length && !info.promos.length) {
      if (!auto) {
        setStatus(st, 'Kein Text erkannt. Näher ran, Spiegelungen vermeiden oder über „Suchen“ eingeben.', true);
        $('#scanResults').innerHTML = '<p class="empty">Nichts erkannt.</p>';
      }
      return;
    }
    setStatus(st, 'Suche in der Kartendatenbank …');
    // Sprache vom Kartenaufdruck ("PAR DE") hat Vorrang; fehlende Sets werden automatisch auf Englisch gesucht
    const lang = info.cardLang && LANGS[info.cardLang] ? info.cardLang : S().lang;
    const cands = await findCandidates(info, texts, lang, api, { onStatus: (m) => setStatus(st, m) });
    const v = verdict(cands);
    if (auto && v !== 'sure') {
      setStatus(st, 'Auto-Scan läuft … Karte ruhig halten.');
      return;
    }
    renderCandidates(cands, v, lang);
    if (!cands.length) {
      setStatus(st, 'Keine passende Karte gefunden. Tipp: Über „Suchen“ Name und Nummer eingeben.', true);
      return;
    }
    setStatus(st, v === 'sure' ? `Erkannt: ${cands[0].name} (${cands[0].setName})` : v === 'likely' ? 'Wahrscheinlicher Treffer – bitte prüfen.' : 'Unsicher – bitte die richtige Karte antippen.');
    if (v === 'sure' && !(auto && lastAutoId === cands[0].id)) {
      lastAutoId = cands[0].id;
      openCard(cands[0].id, { lang: cands[0].lang || lang, ocrLang: info.cardLang });
    }
  } catch (e) {
    console.error(e);
    setStatus(st, e.message || 'Fehler bei der Erkennung', true);
  } finally {
    busy = false;
    $('#camGuide').classList.remove('busy');
    $('#btnShot').disabled = !stream;
    if (auto) scheduleAuto();
  }
}

function scheduleAuto(ms = 1200) {
  clearTimeout(autoTimer);
  if (!$('#autoScan').checked || !stream) return;
  autoTimer = setTimeout(() => {
    if (!$('#sheet').hidden || current !== 'scan') return scheduleAuto(1500);
    scanFrame({ auto: true });
  }, ms);
}

function renderOcrInfo(info) {
  const parts = [];
  if (info.numbers.length) parts.push('Nummer ' + info.numbers.map((n) => `<code>${esc(n.num)}/${esc(n.total)}</code>`).join(' '));
  if (info.names.length) parts.push('Name ' + info.names.slice(0, 2).map((n) => `<code>${esc(n.name)}</code>`).join(' '));
  if (info.setCode) parts.push(`Set <code>${esc(info.setCode)}</code>`);
  if (info.hp) parts.push(`KP <code>${info.hp}</code>`);
  $('#ocrInfo').innerHTML = parts.length ? 'Gelesen: ' + parts.join(' · ') : '';
}

function candRow(c, best, priceHtml = '<small>Preis lädt …</small>') {
  return `<button class="cand${best ? ' best' : ''}" data-open="${esc(c.id)}" data-lang="${esc(c.lang || '')}">
    ${imgTag(c.image, c.name)}
    <div><div class="t">${esc(c.name)} ${best ? '<span class="tag match">bester Treffer</span>' : ''}</div>
    <div class="m">${esc(c.setName || c.setId)} · ${esc(c.localId)}${c.setTotal ? '/' + esc(c.setTotal) : ''}</div>
    <div class="m">${c.reasons?.length ? 'Übereinstimmung: ' + esc(c.reasons.join(', ')) : ''}</div></div>
    <div class="p" data-price="${esc(c.id)}">${priceHtml}</div>
  </button>`;
}

function renderCandidates(cands, v, lang) {
  const box = $('#scanResults');
  if (!cands.length) {
    box.innerHTML = '<p class="empty">Keine Treffer.</p>';
    return;
  }
  cands.forEach((c) => (c.lang = c.lang || lang));
  box.innerHTML = cands.slice(0, 12).map((c, i) => candRow(c, i === 0 && v !== 'unsure')).join('');
  fillPrices(cands.slice(0, 6), lang, box);
}

// Preise für Trefferlisten nachladen
async function fillPrices(list, lang, root) {
  await Promise.all(
    list.map(async (c) => {
      const cell = root.querySelector(`[data-price="${CSS.escape(c.id)}"]`);
      try {
        const card = await loadCard(c.id, c.lang || lang);
        if (!cell) return;
        const e = estFor(api.pricesFor(card, defaultVariant(card)), defaultVariant(card));
        cell.innerHTML = e.value != null ? `${eur(e.value)}<small>${esc(VARIANTS[defaultVariant(card)])}</small>` : '<small>kein Preis</small>';
      } catch {
        if (cell) cell.innerHTML = '<small>–</small>';
      }
    })
  );
}

// ======================= Suchen =======================

async function doSearch(q) {
  const st = $('#searchStatus');
  const box = $('#searchResults');
  q = q.trim();
  if (!q) return;
  const lang = S().lang;
  setStatus(st, 'Suche …');
  box.innerHTML = '';
  try {
    const info = parseOcr(q);
    const namePart = q.replace(/[A-Z]{0,2}\d{1,3}\s*\/\s*[A-Z]{0,2}\d{1,3}/gi, '').trim();
    let results;
    if (info.numbers.length) {
      info.names = findNames(namePart);
      results = await findCandidates(info, { name: namePart, all: namePart }, lang, api, { onStatus: (m) => setStatus(st, m) });
      if (namePart) results = results.filter((r) => r.nameSim > 0.5 || r.reasons.includes('Nummer'));
    } else {
      results = await searchByName(namePart, lang, (m) => setStatus(st, m));
      if (!results.length) {
        // letzte Rückfallebene: zweite Datenbank (englisch)
        results = await api.ptcgCandidates({ numbers: [], promos: [], names: [{ name: namePart }] }).catch(() => []);
      }
    }
    if (!results.length) {
      setStatus(st, `Keine Karten zu „${q}“ gefunden. Tipp: Kartensprache in den Einstellungen prüfen (aktuell ${LANGS[lang]}).`, true);
      return;
    }
    setStatus(st, `${results.length} Karte${results.length > 1 ? 'n' : ''} gefunden${results.length > 120 ? ' – die ersten 120 werden angezeigt' : ''}.`);
    box.innerHTML = results.slice(0, 120).map((c) => tileHtml(c, c.lang || lang)).join('');
  } catch (e) {
    setStatus(st, e.message || 'Fehler bei der Suche', true);
  }
}

// Namenssuche: Zusätze (ex, EX, V, VMAX, GX …) unabhängig von Schreibweise ("Eisenblatt EX" → "Eisenblatt-ex"),
// Tippfehler über die Pokémon-Namensliste, Karten in Kartensprache und auf Englisch
const NAME_SUFFIX = /^(.*?)[\s\-]+(vmax|vstar|v-union|gx|ex|v|break|lv\.?\s?x|prime|legend|δ)$/i;
const flat = (x) => norm(x).replace(/[^a-z0-9δ]/g, '');

async function searchByName(q, lang, onStatus) {
  q = q.replace(/\s+/g, ' ').trim();
  const m = q.match(NAME_SUFFIX);
  const base = m && m[1].trim().length >= 2 ? m[1].trim() : q;
  const suffix = m && base !== q ? flat(m[2]) : '';
  const langs = lang !== 'en' ? [lang, 'en'] : ['en'];
  const setLists = await Promise.all(langs.map((l) => api.tcgdexSets(l).catch(() => [])));
  const setMap = new Map();
  const order = new Map();
  setLists.slice().reverse().forEach((sl) => sl.forEach((s, i) => { setMap.set(s.id, s); order.set(s.id, i); }));
  const seen = new Map();
  const run = async (terms) => {
    const lists = await Promise.all(terms.flatMap((t) => langs.map((l) => api.tcgdexSearch(l, t).then((r) => r.map((c) => ({ ...c, lang: c.lang || l }))).catch(() => []))));
    lists.forEach((list) => list.forEach((c) => { if (!seen.has(c.id)) seen.set(c.id, c); }));
  };
  // 1) wie eingegeben und ohne Zusatz; "Mega Glurak" → auch "Glurak"
  const terms = [...new Set([q, base, base.replace(/^(mega|m)[\s\-]+/i, '')])].filter((t) => t.length >= 2);
  await run(terms);
  let fuzzy = '';
  // 2) Tippfehler: ähnlichster Pokémon-Name ("Glurack" → Glurak/Charizard)
  if (!seen.size) {
    const sp = findNames(base, 2).filter((n) => n.sim >= 0.72);
    if (sp.length) {
      onStatus?.(`Meintest du „${sp[0].name}“? Suche …`);
      await run([...new Set(sp.flatMap((n) => [n.name, ...speciesNames(n.id, lang)]))]);
      fuzzy = sp[0].name;
    }
  }
  // 3) einzelne Wörter (Trainerkarten, z. B. "Professor Eich")
  if (!seen.size && base.includes(' ')) await run(base.split(' ').filter((w) => w.length >= 4));
  const mega = /^(mega|m)[\s\-]+/i.test(base);
  const qn = flat(q), bn = flat(fuzzy || base.replace(/^(mega|m)[\s\-]+/i, ''));
  const rank = (name) => {
    const cn = flat(name);
    if (mega && (cn.startsWith('mega' + bn) || cn.startsWith('m' + bn))) return suffix && !cn.endsWith(suffix) ? 80 : 98;
    if (cn === qn || (suffix && cn === flat(base) + suffix)) return 100;
    if (suffix && cn.includes(bn) && cn.endsWith(suffix)) return cn.startsWith(bn) ? 85 : 70;
    if (cn === bn) return suffix ? 55 : 95;
    if (cn.startsWith(bn)) return 45;
    if (cn.includes(bn)) return 35;
    return 10;
  };
  return [...seen.values()]
    .map((c) => {
      const set = setMap.get(api.setIdOf(c.id));
      return { ...c, setId: api.setIdOf(c.id), setName: set?.name || '', setTotal: set?.official ?? null, _o: order.get(api.setIdOf(c.id)) ?? -1, _r: rank(c.name) };
    })
    .sort((a, b) => b._r - a._r || b._o - a._o);
}

// Name einer Art in Kartensprache und Englisch (aus der Namensliste)
function speciesNames(id, lang) {
  const sp = speciesById(id);
  if (!sp) return [];
  return [lang === 'fr' ? sp[3] : sp[1], sp[2]].filter(Boolean);
}

function tileHtml(c, lang) {
  const owned = store.ownedCount(c.id);
  return `<button class="tile" data-open="${esc(c.id)}" data-lang="${esc(lang)}">
    <div class="img">${imgTag(c.image, c.name)}${owned ? `<span class="qty">${owned}×</span>` : ''}</div>
    <div class="t">${esc(c.name)}</div>
    <div class="m">${esc(c.setName || c.setId)} · ${esc(c.localId)}${c.setTotal ? '/' + esc(c.setTotal) : ''}</div>
  </button>`;
}

// ======================= Detailansicht =======================

let sheetState = null;

function openSheet(html) {
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeSheet() {
  $('#sheet').hidden = true;
  document.body.style.overflow = '';
  sheetState = null;
  if (current === 'collection') renderCollection();
  if (current === 'board') renderBoard();
  if (current === 'scan') scheduleAuto(1500);
}

async function openCard(id, { lang = S().lang, item = null, ocrLang = null } = {}) {
  openSheet('<p class="status">Karte wird geladen …</p>');
  const token = {};
  sheetState = { token };
  try {
    const card = await loadCard(id, lang);
    if (sheetState?.token !== token) return;
    if (!card) {
      $('#sheetBody').innerHTML = '<p class="status err">Karte nicht gefunden.</p>';
      return;
    }
    const variant = item?.variant || defaultVariant(card);
    sheetState = {
      token,
      card,
      item,
      variant,
      condition: item?.condition || 'NM',
      cardLang: item?.cardLang || ocrLang || lang,
    };
    renderSheet();
    // Zweite Quelle im Hintergrund
    if (S().ptcg && !card.ptcgTried) {
      loadCard(id, lang, { ptcg: true }).then(() => {
        if (sheetState?.token === token) renderPrice();
      });
    }
    if (item) refreshItemFromCard(item, card);
  } catch (e) {
    if (sheetState?.token === token) $('#sheetBody').innerHTML = `<p class="status err">${esc(e.message || 'Fehler beim Laden')}</p>`;
  }
}

function refreshItemFromCard(item, card) {
  const e = estFor(api.pricesFor(card, item.variant), item.variant, item.condition);
  store.setItemPrice(item.uid, api.pricesFor(card, item.variant), e);
  if (!item.image && (card.image || card.imageFull)) item.image = card.image || card.imageFull;
  store.commit();
}

function renderSheet() {
  const { card, item, variant, condition } = sheetState;
  const owned = store.ownedCount(card.id);
  const vs = availableVariants(card);
  $('#sheetBody').innerHTML = `
  <div class="detail">
    <div class="art">${card.image || card.imageFull ? `<img src="${esc(imgSrc(card.image || card.imageFull, 'high'))}" alt="${esc(card.name)}">` : `<div class="ph">${esc(card.name)}<br>(kein Bild)</div>`}</div>
    <div>
      <h2 id="sheetTitle">${esc(card.name)}</h2>
      <div class="meta">${card.setLogo ? `<img src="${esc(api.logoUrl(card.setLogo))}" alt="" onerror="this.remove()">` : ''}${esc(card.setName)} · Nr. ${esc(card.localId)}${card.setTotal ? '/' + esc(card.setTotal) : ''}${card.rarity ? ' · ' + esc(card.rarity) : ''}${card.illustrator ? ' · Illus. ' + esc(card.illustrator) : ''}</div>
      ${owned && !item ? `<div class="owned">Schon ${owned}× in deiner Sammlung</div>` : ''}
      <h3>Variante</h3>
      <div class="chips" id="varChips">${vs.map((v) => `<button class="chip" data-variant="${v}" aria-pressed="${v === variant}">${VARIANTS[v]}</button>`).join('')}</div>
      <h3>Zustand</h3>
      <div class="chips" id="condChips">${CONDITIONS.map((c) => `<button class="chip" data-cond="${c.id}" aria-pressed="${c.id === condition}" title="${esc(c.label)}">${c.id}</button>`).join('')}</div>
      <div id="priceArea"></div>
      ${item ? itemForm(item) : addForm()}
    </div>
  </div>`;
  renderPrice();
}

function renderPrice() {
  if (!sheetState?.card) return;
  const { card, variant, condition } = sheetState;
  const prices = api.pricesFor(card, variant);
  const e = estFor(prices, variant, condition);
  sheetState.est = e;
  const s = S();
  const cm = prices?.cardmarket, tp = prices?.tcgplayer;
  const condLbl = CONDITIONS.find((c) => c.id === condition);
  const rows = e.indicators
    .filter((i) => i.eur != null)
    .map((i) => `<tr><td>${esc(i.label)}${i.w > 0 ? '' : ' <span class="src">(nur Info)</span>'}</td><td class="r">${i.cur === 'USD' ? usd(i.raw) : ''}</td><td class="r">${eur(i.eur)}</td></tr>`)
    .join('');
  const q = encodeURIComponent((card.nameEn || card.name) + ' ' + (card.setNameEn || card.setName));
  const cmLink = cm?.url || `https://www.cardmarket.com/de/Pokemon/Products/Search?searchString=${encodeURIComponent(card.nameEn || card.name)}`;
  const tpLink = tp?.url || `https://www.tcgplayer.com/search/pokemon/product?q=${q}`;
  const color = e.level === 'hoch' ? 'var(--up)' : e.level === 'mittel' ? 'var(--warn)' : 'var(--down)';
  $('#priceArea').innerHTML = `
    <div class="pricebox">
      ${e.value != null ? `
        <div class="l">Geschätzter Wert · ${esc(VARIANTS[variant])} · ${esc(condLbl.label)}${condLbl.id !== 'NM' ? ` (${Math.round((s.cond[condition] ?? 1) * 100)} %)` : ''}</div>
        <div class="big">${eur(e.value)}</div>
        <div class="range">Spanne der Quellen: ${eur(e.low)} – ${eur(e.high)}${e.trend30 != null ? ` · Trend ggü. 30 Tage: <b class="${e.trend30 >= 0 ? 'up' : 'down'}">${pct(e.trend30)}</b>` : ''}</div>
        <div class="qbar" title="Verlässlichkeit ${e.score} von 100"><b style="width:${e.score}%;background:${color}"></b></div>
        <div>${levelTag(e)} <span class="range">Verlässlichkeit ${e.score}/100</span></div>`
        : '<div class="big">–</div><div class="range">Keine Preisdaten für diese Karte/Variante.</div>'}
      ${e.notes.length ? `<ul class="why">${e.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    </div>
    ${rows ? `<table class="ptable"><thead><tr><th>Quelle (Zustand NM)</th><th class="r">Original</th><th class="r">in EUR</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
    <p class="hint" style="margin-top:8px">Stand: ${cm ? 'Cardmarket ' + fmtDate(cm.updated) : ''}${cm && tp ? ' · ' : ''}${tp ? 'TCGplayer ' + fmtDate(tp.updated) : ''}${tp ? ` · Kurs 1 USD = ${s.usdEur.toFixed(4).replace('.', ',')} EUR` : ''} · Daten: ${esc([cm?.via, tp?.via].filter(Boolean).join(', ') || '–')}${card.ptcgError ? ' · pokemontcg.io nicht erreichbar' : ''}</p>
    <div class="links"><a href="${esc(cmLink)}" target="_blank" rel="noopener">Auf Cardmarket prüfen ↗</a><a href="${esc(tpLink)}" target="_blank" rel="noopener">Auf TCGplayer prüfen ↗</a></div>`;
}

function addForm() {
  const st = sheetState;
  return `<h3>Zur Sammlung hinzufügen</h3>
  <form id="addForm" class="form-grid">
    <label>Anzahl<input type="number" name="qty" min="1" max="999" value="1" inputmode="numeric"></label>
    <label>Kaufpreis (€, optional)<input type="number" name="buy" min="0" step="0.01" inputmode="decimal" placeholder="z. B. 2,50"></label>
    <label>Sprache der Karte<select name="cardLang">${Object.entries(LANGS).map(([k, v]) => `<option value="${k}" ${k === st.cardLang ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label style="grid-column:1/-1">Notiz<input type="text" name="note" maxlength="200" placeholder="z. B. Binder 2, Seite 4"></label>
    <div class="btnrow" style="grid-column:1/-1"><button class="btn primary big" type="submit">Zur Sammlung hinzufügen</button></div>
  </form>`;
}

function itemForm(item) {
  const hist = (item.hist || []).slice(-30);
  return `<h3>In deiner Sammlung</h3>
  <form id="itemForm" class="form-grid">
    <label>Anzahl<input type="number" name="qty" min="1" max="999" value="${item.qty}" inputmode="numeric"></label>
    <label>Kaufpreis (€)<input type="number" name="buy" min="0" step="0.01" inputmode="decimal" value="${item.buyPrice ?? ''}"></label>
    <label>Sprache der Karte<select name="cardLang">${Object.entries(LANGS).map(([k, v]) => `<option value="${k}" ${k === item.cardLang ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label style="grid-column:1/-1">Notiz<input type="text" name="note" maxlength="200" value="${esc(item.note || '')}"></label>
    <div class="btnrow" style="grid-column:1/-1"><button class="btn primary" type="submit">Änderungen speichern</button><button class="btn danger" type="button" id="btnRemove">Aus Sammlung entfernen</button></div>
  </form>
  <p class="hint">Hinzugefügt am ${fmtDate(item.addedAt)}${item.buyPrice != null && item.est?.value != null ? ` · Gewinn/Verlust: <b class="${item.est.value - item.buyPrice >= 0 ? 'up' : 'down'}">${eur((item.est.value - item.buyPrice) * item.qty)}</b>` : ''}</p>
  ${hist.length >= 2 ? `<h3>Preisverlauf dieser Karte</h3>${sparkline(hist.map((h) => ({ d: h[0], v: h[1] })), 'Wert')}` : ''}`;
}

// Klicks im Sheet
$('#sheet').addEventListener('click', async (ev) => {
  const t = ev.target;
  if (t.closest('[data-close]')) return closeSheet();
  const vb = t.closest('[data-variant]');
  if (vb && sheetState) {
    sheetState.variant = vb.dataset.variant;
    $$('#varChips .chip').forEach((b) => b.setAttribute('aria-pressed', b === vb));
    renderPrice();
    return;
  }
  const cb = t.closest('[data-cond]');
  if (cb && sheetState) {
    sheetState.condition = cb.dataset.cond;
    $$('#condChips .chip').forEach((b) => b.setAttribute('aria-pressed', b === cb));
    renderPrice();
    return;
  }
  if (t.id === 'btnRemove' && sheetState?.item) {
    if (await ask(`„${sheetState.item.name}“ aus der Sammlung entfernen?`, 'Entfernen')) {
      store.removeItem(sheetState.item.uid);
      toast('Entfernt');
      closeSheet();
    }
  }
});

$('#sheet').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const st = sheetState;
  if (!st) return;
  const qty = Math.max(1, parseInt(f.qty.value, 10) || 1);
  const buyRaw = String(f.buy.value).replace(',', '.');
  const buyPrice = buyRaw === '' ? null : Math.max(0, parseFloat(buyRaw) || 0);
  const note = f.note.value.trim();
  const prices = api.pricesFor(st.card, st.variant);
  const e = estFor(prices, st.variant, st.condition);
  const est = e.value != null ? { value: e.value, level: e.level, score: e.score, low: e.low, high: e.high, trend30: e.trend30 } : null;
  if (f.id === 'addForm') {
    const c = st.card;
    store.addItem({
      cardId: c.id, lang: c.lang, name: c.name, nameEn: c.nameEn || null, setId: c.setId, setName: c.setName, setTotal: c.setTotal, localId: c.localId,
      rarity: c.rarity, image: c.image || c.imageFull || null, variant: st.variant, condition: st.condition, cardLang: f.cardLang.value,
      qty, buyPrice, note, prices, priceAt: new Date().toISOString(), est,
    });
    store.snapshotValue();
    requestPersist();
    toast(`${qty}× ${c.name} hinzugefügt`);
    closeSheet();
  } else if (f.id === 'itemForm') {
    store.updateItem(st.item.uid, { qty, buyPrice, note, cardLang: f.cardLang.value, variant: st.variant, condition: st.condition, prices, est, priceAt: new Date().toISOString() });
    store.snapshotValue();
    toast('Gespeichert');
    closeSheet();
  }
});

let persistAsked = false;
function requestPersist() {
  if (persistAsked) return;
  persistAsked = true;
  navigator.storage?.persist?.().catch(() => {});
}

// ======================= Sammlung =======================

function sortItems(items, how) {
  const a = [...items];
  const val = (i) => (i.est?.value ?? -1) * (i.qty || 1);
  if (how === 'value') a.sort((x, y) => val(y) - val(x));
  else if (how === 'added') a.sort((x, y) => String(y.addedAt).localeCompare(String(x.addedAt)));
  else if (how === 'name') a.sort((x, y) => x.name.localeCompare(y.name, 'de'));
  else if (how === 'set') a.sort((x, y) => String(x.setName).localeCompare(String(y.setName), 'de') || (parseInt(x.localId, 10) || 0) - (parseInt(y.localId, 10) || 0));
  else if (how === 'gain') {
    const g = (i) => (i.buyPrice != null && i.est?.value != null ? (i.est.value - i.buyPrice) * i.qty : -Infinity);
    a.sort((x, y) => g(y) - g(x));
  }
  return a;
}

function filterItems(items, q) {
  q = q.trim().toLowerCase();
  if (!q) return items;
  return items.filter((i) => [i.name, i.nameEn, i.setName, i.localId, i.rarity, i.note, VARIANTS[i.variant]].some((x) => String(x || '').toLowerCase().includes(q)));
}

function renderCollection() {
  const items = store.getCollection();
  const t = store.totals();
  $('#colSub').textContent = items.length ? `${t.count} Karten in ${t.entries} Einträgen` : 'Noch leer – scanne oder suche deine erste Karte.';
  const top = sortItems(items, 'value')[0];
  const gain = t.cost > 0 ? t.costKnownValue - t.cost : null;
  const oldest = items.reduce((m, i) => (i.priceAt && (!m || i.priceAt < m) ? i.priceAt : m), null);
  $('#colKpis').innerHTML = items.length
    ? `<div class="kpi hero"><div class="l">Gesamtwert</div><div class="v">${eur(t.value, true)}</div><div class="d">${t.unpriced ? t.unpriced + ' ohne Preis' : 'alle Karten bepreist'}</div></div>
       <div class="kpi"><div class="l">Karten</div><div class="v">${t.count}</div><div class="d">${t.entries} Einträge</div></div>
       <div class="kpi"><div class="l">Wertvollste Karte</div><div class="v">${top?.est?.value != null ? eur(top.est.value) : '–'}</div><div class="d">${esc(top?.name || '')}</div></div>
       ${gain != null ? `<div class="kpi"><div class="l">Gewinn ggü. Kaufpreis</div><div class="v ${gain >= 0 ? 'up' : 'down'}">${eur(gain, true)}</div><div class="d">bei Karten mit Kaufpreis</div></div>` : ''}
       <div class="kpi"><div class="l">Preisstand</div><div class="v" style="font-size:22px">${oldest ? fmtDate(oldest) : '–'}</div><div class="d">${oldest && daysSince(oldest) > 1 ? '<span class="down">bitte aktualisieren</span>' : 'aktuell'}</div></div>`
    : '';
  const list = sortItems(filterItems(items, $('#colFilter').value), $('#colSort').value);
  $('#colGrid').innerHTML = list.length
    ? list
        .map(
          (i) => `<button class="tile" data-item="${esc(i.uid)}">
      <div class="img">${imgTag(i.image, i.name)}${i.qty > 1 ? `<span class="qty">${i.qty}×</span>` : ''}</div>
      <div class="t">${esc(i.name)}</div>
      <div class="m">${esc(i.setName)} · ${esc(i.localId)}${i.setTotal ? '/' + esc(i.setTotal) : ''}<br>${esc(VARIANTS[i.variant] || i.variant)} · ${esc(i.condition)}</div>
      <div class="v">${i.est?.value != null ? eur(i.est.value * i.qty) : '–'} ${levelTag(i.est)}</div>
    </button>`
        )
        .join('')
    : items.length
      ? '<p class="empty">Keine Treffer für diesen Filter.</p>'
      : '<p class="empty">Deine Sammlung ist leer. Unter „Scannen“ oder „Suchen“ Karten hinzufügen.</p>';
}

async function refreshAll() {
  const items = store.getCollection();
  if (!items.length) return;
  const st = $('#colStatus'), pr = $('#colProgress');
  const btn = $('#btnRefreshAll');
  btn.disabled = true;
  const ids = [...new Map(items.map((i) => [i.lang + ':' + i.cardId, i])).values()];
  let done = 0, failed = 0;
  setProgress(pr, 0);
  const work = async (it) => {
    try {
      cardMem.delete(it.lang + ':' + it.cardId);
      const card = await loadCard(it.cardId, it.lang, { ptcg: true });
      if (card) for (const x of items.filter((y) => y.cardId === it.cardId && y.lang === it.lang)) refreshItemData(x, card);
      else failed++;
    } catch {
      failed++;
    }
    done++;
    setProgress(pr, done / ids.length);
    setStatus(st, `Preise werden aktualisiert … ${done}/${ids.length}`);
  };
  const queue = [...ids];
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) await work(queue.shift());
  }));
  store.commit();
  store.snapshotValue();
  setProgress(pr, null);
  btn.disabled = false;
  setStatus(st, failed ? `${ids.length - failed} von ${ids.length} aktualisiert – ${failed} nicht erreichbar.` : `Alle Preise aktualisiert (${fmtDate(new Date().toISOString())}).`, failed > 0);
  renderCollection();
}
function refreshItemData(item, card) {
  const prices = api.pricesFor(card, item.variant);
  const e = estFor(prices, item.variant, item.condition);
  store.setItemPrice(item.uid, prices, e);
  if (!item.image && (card.image || card.imageFull)) item.image = card.image || card.imageFull;
}

// Nach Änderung der Preis-Einstellungen: Werte aus gespeicherten Preisen neu berechnen (ohne Netz)
function recomputeAll() {
  for (const it of store.getCollection()) {
    if (!it.prices) continue;
    const e = estFor(it.prices, it.variant, it.condition);
    it.est = e.value != null ? { value: e.value, level: e.level, score: e.score, low: e.low, high: e.high, trend30: e.trend30 } : null;
  }
  store.commit();
}

// ======================= Preistafel =======================

let boardMode = 'table';
let boardSort = { key: 'total', dir: -1 };
const boardOpts = { min: 0, markup: 0, round: 'none' };

function renderBoard() {
  $$('#view-board .seg button').forEach((b) => b.setAttribute('aria-selected', b.dataset.mode === boardMode));
  const t = store.totals();
  $('#boardSub').textContent = boardMode === 'set' ? 'Aktuelle Marktpreise aller Karten eines Sets – Zeile antippen für Details' : t.count ? `${t.count} Karten · Gesamtwert ${eur(t.value)}` : 'Noch keine Karten in der Sammlung.';
  if (boardMode === 'set') return renderSetBoard();
  const items = store.getCollection();
  if (!items.length) {
    $('#boardBody').innerHTML = '<p class="empty">Die Preistafel zeigt die Werte deiner Sammlung. Füge zuerst Karten hinzu.</p>';
    return;
  }
  if (boardMode === 'tiles') return renderTiles(items);
  const hist = store.getHistory();
  const prev = hist.length >= 2 ? hist[hist.length - 2] : null;
  const ago30 = hist.filter((h) => daysSince(h.d + 'T12:00:00') >= 28).slice(-1)[0];
  const ch = (ref) => (ref && ref.v > 0 ? `<span class="${t.value >= ref.v ? 'up' : 'down'}">${pct(t.value / ref.v - 1, 1)}</span>` : '–');
  const rows = [...items].map((i) => ({ i, unit: i.est?.value ?? null, total: i.est?.value != null ? i.est.value * i.qty : null }));
  const k = boardSort.key, d = boardSort.dir;
  rows.sort((a, b) => {
    const va = k === 'name' ? a.i.name : k === 'set' ? a.i.setName : k === 'trend' ? a.i.est?.trend30 ?? -9 : k === 'qty' ? a.i.qty : k === 'unit' ? a.unit ?? -1 : a.total ?? -1;
    const vb = k === 'name' ? b.i.name : k === 'set' ? b.i.setName : k === 'trend' ? b.i.est?.trend30 ?? -9 : k === 'qty' ? b.i.qty : k === 'unit' ? b.unit ?? -1 : b.total ?? -1;
    return (typeof va === 'string' ? va.localeCompare(vb, 'de') : va - vb) * d;
  });
  const th = (key, label, r = false) => `<th class="${r ? 'r' : ''}"><button data-sort="${key}">${label}${boardSort.key === key ? (boardSort.dir < 0 ? ' ↓' : ' ↑') : ''}</button></th>`;
  $('#boardBody').innerHTML = `
    <div class="kpis">
      <div class="kpi hero"><div class="l">Gesamtwert</div><div class="v">${eur(t.value, true)}</div><div class="d">${t.count} Karten</div></div>
      <div class="kpi"><div class="l">Seit letzter Aktualisierung</div><div class="v">${prev ? ch(prev) : '–'}</div><div class="d">${prev ? 'ggü. ' + fmtDate(prev.d) : 'noch kein Vergleich'}</div></div>
      <div class="kpi"><div class="l">Seit ca. 30 Tagen</div><div class="v">${ago30 ? ch(ago30) : '–'}</div><div class="d">${ago30 ? 'ggü. ' + fmtDate(ago30.d) : 'Verlauf entsteht noch'}</div></div>
      <div class="kpi"><div class="l">Ø Wert pro Karte</div><div class="v">${eur(t.count ? t.value / t.count : null)}</div><div class="d">${t.unpriced ? t.unpriced + ' ohne Preis' : ''}</div></div>
    </div>
    <div class="chart"><div class="l">Wert der Sammlung</div>${hist.length >= 2 ? sparkline(hist, 'Gesamtwert', 180) : '<p class="hint" style="padding:16px 0">Der Verlauf entsteht, sobald du die Preise an mehreren Tagen aktualisierst.</p>'}</div>
    <div class="board-tools"><button class="btn" id="btnBoardRefresh">Preise aktualisieren</button><button class="btn" id="btnBoardCsv">Liste kopieren (CSV)</button></div>
    <div class="scroll"><table class="board-table">
      <thead><tr><th></th>${th('name', 'Karte')}${th('set', 'Set')}<th>Variante</th>${th('qty', 'Anz.', true)}${th('unit', 'Einzelwert', true)}${th('total', 'Gesamt', true)}${th('trend', 'Trend 30 T.', true)}<th>Verlässl.</th><th>Stand</th></tr></thead>
      <tbody>${rows
        .map(
          ({ i, unit, total }) => `<tr data-item="${esc(i.uid)}">
        <td>${imgSrc(i.image) ? `<img src="${esc(imgSrc(i.image))}" alt="" loading="lazy">` : ''}</td>
        <td><div class="nm">${esc(i.name)}</div><div class="st">${esc(i.localId)}${i.setTotal ? '/' + esc(i.setTotal) : ''}${i.rarity ? ' · ' + esc(i.rarity) : ''}</div></td>
        <td>${esc(i.setName)}</td>
        <td>${esc(VARIANTS[i.variant] || i.variant)}<div class="st">${esc(i.condition)}</div></td>
        <td class="r">${i.qty}</td><td class="r">${eur(unit)}</td><td class="r"><b>${eur(total)}</b></td>
        <td class="r">${i.est?.trend30 != null ? `<span class="${i.est.trend30 >= 0 ? 'up' : 'down'}">${pct(i.est.trend30)}</span>` : '–'}</td>
        <td>${levelTag(i.est)}</td><td>${i.priceAt ? fmtDate(i.priceAt) : '–'}</td></tr>`
        )
        .join('')}</tbody>
    </table></div>`;
}

function salePrice(v) {
  if (v == null) return null;
  let p = v * (1 + boardOpts.markup / 100);
  if (boardOpts.round === '0.5') p = Math.ceil(p * 2) / 2;
  else if (boardOpts.round === '1') p = Math.ceil(p);
  else if (boardOpts.round === '5') p = Math.ceil(p / 5) * 5;
  return p;
}

function renderTiles(items) {
  const list = sortItems(items, 'value').filter((i) => (i.est?.value ?? 0) >= boardOpts.min);
  $('#boardBody').innerHTML = `
    <div class="board-tools">
      <label>ab Wert (€)<input type="number" id="boMin" min="0" step="1" value="${boardOpts.min}" inputmode="decimal"></label>
      <label>Aufschlag (%)<input type="number" id="boMarkup" min="-90" max="500" step="5" value="${boardOpts.markup}" inputmode="decimal"></label>
      <label>Runden<select id="boRound"><option value="none">nicht runden</option><option value="0.5">auf 0,50 €</option><option value="1">auf 1 €</option><option value="5">auf 5 €</option></select></label>
      <button class="btn primary" id="btnPrint">Drucken</button>
    </div>
    ${list.length ? `<div class="tiles">${list
      .map((i) => `<div class="ptile" data-item="${esc(i.uid)}">${imgSrc(i.image, 'high') ? `<img src="${esc(imgSrc(i.image, 'high'))}" alt="${esc(i.name)}" loading="lazy">` : ''}
        <div class="nm">${esc(i.name)}</div><div class="st">${esc(i.setName)} · ${esc(i.localId)}${i.setTotal ? '/' + esc(i.setTotal) : ''} · ${esc(VARIANTS[i.variant] || '')} · ${esc(i.condition)}</div>
        <div class="pr">${eur(salePrice(i.est?.value))}</div></div>`)
      .join('')}</div>` : '<p class="empty">Keine Karten über dieser Wertgrenze.</p>'}`;
  $('#boRound').value = boardOpts.round;
}

// --- Set-Preistafel (Marktpreise eines ganzen Sets, Daten von TCGdex) ---
let setBoard = { sets: null, setId: '', rows: null, error: null, loading: false, progress: null };

async function renderSetBoard() {
  const body = $('#boardBody');
  const lang = S().lang;
  if (!setBoard.sets && !setBoard.loading) {
    setBoard.loading = true;
    body.innerHTML = '<p class="status">Set-Liste wird geladen …</p>';
    try {
      const [l, e] = await Promise.all([api.tcgdexSets(lang).catch(() => []), lang !== 'en' ? api.tcgdexSets('en') : Promise.resolve([])]);
      const map = new Map();
      e.forEach((s) => map.set(s.id, { ...s, lang: 'en' }));
      l.forEach((s) => map.set(s.id, { ...s, lang }));
      // neueste zuerst (TCGdex liefert chronologisch)
      const order = [...(e.length ? e : l).map((s) => s.id)];
      setBoard.sets = [...map.values()].sort((a, b) => order.indexOf(b.id) - order.indexOf(a.id));
      if (!setBoard.sets.length) throw new Error('keine Sets');
      setBoard.error = null;
    } catch (err) {
      setBoard.error = err.message;
    }
    setBoard.loading = false;
    if (boardMode === 'set' && current === 'board') renderSetBoard();
    return;
  }
  if (setBoard.loading && !setBoard.sets) return;
  if (!setBoard.sets) {
    body.innerHTML = `<p class="status err">Set-Liste nicht verfügbar (${esc(setBoard.error || 'keine Verbindung')}).</p><button class="btn" id="btnSetRetry">Erneut versuchen</button>`;
    return;
  }
  const opts = setBoard.sets.map((s) => `<option value="${esc(s.id)}" ${s.id === setBoard.setId ? 'selected' : ''}>${esc(s.name)}${s.official ? ` (${s.official} Karten)` : ''}${s.lang !== lang ? ' · engl.' : ''}</option>`).join('');
  let table = '';
  if (setBoard.progress != null) table = `<p class="status">Preise werden geladen … ${Math.round(setBoard.progress * 100)} %</p><div class="progress"><b style="width:${Math.round(setBoard.progress * 100)}%"></b></div>`;
  else if (setBoard.rowsError) table = `<p class="status err">${esc(setBoard.rowsError)}</p>`;
  else if (setBoard.rows) {
    const rows = setBoard.rows;
    const total = rows.reduce((s, r) => s + (r.e.value || 0), 0);
    const missing = rows.filter((r) => r.e.value == null).length;
    table = `<p class="hint">Summe aller Karten (je 1×, Standard-Variante, Zustand NM): <b>${eur(total)}</b>${missing ? ` · ${missing} ohne Preis` : ''} · nach Wert sortiert</p>
    <div class="scroll"><table class="board-table"><thead><tr><th></th><th>Karte</th><th>Seltenheit</th><th>Variante</th><th class="r">Cardmarket Trend</th><th class="r">Ø 30 Tage</th><th class="r">TCGplayer Markt</th><th class="r">Wert</th><th>Verlässl.</th></tr></thead><tbody>
    ${rows
      .map(({ c, e, v, cmB, tpE }) => `<tr data-open="${esc(c.id)}" data-lang="${esc(c.lang)}"><td>${imgSrc(c.image) ? `<img src="${esc(imgSrc(c.image))}" alt="" loading="lazy">` : ''}</td>
      <td><div class="nm">${esc(c.name)}${store.ownedCount(c.id) ? ' <span class="tag match">im Besitz</span>' : ''}</div><div class="st">Nr. ${esc(c.localId)}</div></td><td>${esc(c.rarity || '')}</td><td>${esc(VARIANTS[v])}</td>
      <td class="r">${eur(cmB?.trend)}</td><td class="r">${eur(cmB?.avg30)}</td><td class="r">${tpE?.market ? usd(tpE.market) : '–'}</td><td class="r"><b>${eur(e.value)}</b></td><td>${levelTag(e)}</td></tr>`)
      .join('')}</tbody></table></div>`;
  }
  body.innerHTML = `<div class="board-tools"><label>Set<select id="setSel"><option value="">– Set wählen –</option>${opts}</select></label></div>${table}
    <p class="hint">Quelle: TCGdex (Cardmarket-Preisführer und TCGplayer). Ein Set mit 200 Karten braucht beim ersten Laden einige Sekunden.</p>`;
}

const setRowsCache = new Map();
async function loadSetCards(id) {
  setBoard.setId = id;
  setBoard.rows = null;
  setBoard.rowsError = null;
  if (!id) return renderSetBoard();
  const set = setBoard.sets.find((s) => s.id === id);
  const key = set.lang + ':' + id;
  const cached = setRowsCache.get(key);
  if (cached && Date.now() - cached.t < 3 * 3600e3) {
    setBoard.rows = cached.rows;
    return renderSetBoard();
  }
  setBoard.progress = 0;
  renderSetBoard();
  try {
    const sd = await api.tcgdexSet(set.lang, id);
    if (!sd) throw new Error('Set nicht gefunden');
    const queue = [...sd.cards];
    const rows = [];
    let done = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (queue.length) {
        const brief = queue.shift();
        try {
          const raw = await api.tcgdexCardRaw(set.lang, brief.id);
          if (raw) {
            const card = api.normTcgdexCard(raw, set.lang);
            const v = defaultVariant(card);
            const prices = api.pricesFor(card, v);
            const e = estFor(prices, v);
            const cmB = v === 'reverse' ? prices?.cardmarket?.foil : prices?.cardmarket?.base;
            const tpE = prices?.tcgplayer ? Object.values(prices.tcgplayer.variants)[0] : null;
            rows.push({ c: { ...brief, rarity: card.rarity, lang: set.lang }, e, v, cmB, tpE });
          }
        } catch { /* einzelne Karte überspringen */ }
        done++;
        if (setBoard.setId === id && (done % 6 === 0 || done === sd.cards.length)) {
          setBoard.progress = done / sd.cards.length;
          if (boardMode === 'set' && current === 'board') renderSetBoard();
        }
      }
    }));
    rows.sort((a, b) => (b.e.value ?? -1) - (a.e.value ?? -1));
    setRowsCache.set(key, { t: Date.now(), rows });
    if (setBoard.setId === id) setBoard.rows = rows;
  } catch (err) {
    setBoard.rowsError = err.message;
  }
  setBoard.progress = null;
  if (boardMode === 'set' && current === 'board') renderSetBoard();
}

// Kleines Liniendiagramm (SVG)
function sparkline(points, label, h = 120) {
  const w = 600;
  const vals = points.map((p) => p.v);
  const min = Math.min(...vals), max = Math.max(...vals);
  const pad = 8;
  const span = max - min || max || 1;
  const x = (i) => pad + (i * (w - 2 * pad)) / Math.max(1, points.length - 1);
  const y = (v) => h - 22 - ((v - min) / span) * (h - 40);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const area = d + `L${x(points.length - 1).toFixed(1)},${h - 22}L${x(0).toFixed(1)},${h - 22}Z`;
  const last = points[points.length - 1];
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(label)}-Verlauf" style="height:${h}px">
    <path d="${area}" fill="var(--brand)" opacity=".35"/><path d="${d}" fill="none" stroke="var(--ink)" stroke-width="2.5" vector-effect="non-scaling-stroke"/>
    <text x="${pad}" y="${h - 4}" font-size="12" fill="var(--muted)">${esc(fmtDate(points[0].d))}</text>
    <text x="${w - pad}" y="${h - 4}" font-size="12" fill="var(--muted)" text-anchor="end">${esc(fmtDate(last.d))}: ${esc(eur(last.v))}</text>
  </svg>`;
}

function copyText(text, okMsg) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => toast(okMsg), () => download(text, 'kartenwert.csv', 'text/csv'));
  } else download(text, 'kartenwert.csv', 'text/csv');
}

function download(text, name, type) {
  const blob = new Blob([text], { type });
  const file = new File([blob], name, { type });
  // iPad: Teilen-Menü bevorzugen (Sichern in „Dateien“)
  if (navigator.canShare?.({ files: [file] })) {
    navigator.share({ files: [file], title: name }).catch(() => {});
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

// ======================= Einstellungen =======================

function renderSettings() {
  const s = S();
  const f = $('#settingsForm');
  f.lang.value = s.lang;
  f.ptcg.checked = s.ptcg;
  f.ptcgKey.value = s.ptcgKey || '';
  f.basis.value = s.basis;
  f.usdEur.value = s.usdEur;
  f.autoRate.checked = s.autoRate;
  $('#condGrid').innerHTML = CONDITIONS.map((c) => `<label>${c.id} – ${esc(c.label)} (%)<input type="number" name="cond_${c.id}" min="1" max="100" step="1" value="${Math.round((s.cond[c.id] ?? c.factor) * 100)}" inputmode="numeric"></label>`).join('');
  let used = 0;
  try {
    for (const k of Object.keys(localStorage)) used += (localStorage.getItem(k) || '').length;
  } catch { /* egal */ }
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#storageInfo').textContent = `Speicher belegt: ca. ${(used / 1024).toFixed(0)} KB · ${store.getCollection().length} Einträge · Wechselkurs ${s.rateDate ? 'vom ' + fmtDate(s.rateDate) : 'manuell'}${standalone ? '' : ' · Tipp: In Safari „Teilen → Zum Home-Bildschirm“ wählen, dann läuft Kartenwert wie eine App und die Daten bleiben dauerhaft erhalten.'}`;
}

$('#settingsForm').addEventListener('change', (ev) => {
  const f = ev.currentTarget;
  const cond = {};
  for (const c of CONDITIONS) {
    const v = parseFloat(f['cond_' + c.id]?.value);
    cond[c.id] = isFinite(v) && v > 0 ? Math.min(100, v) / 100 : c.factor;
  }
  const rate = parseFloat(String(f.usdEur.value).replace(',', '.'));
  const before = S();
  const s = store.saveSettings({
    lang: f.lang.value,
    ptcg: f.ptcg.checked,
    ptcgKey: f.ptcgKey.value.trim(),
    basis: f.basis.value,
    usdEur: isFinite(rate) && rate > 0 ? rate : before.usdEur,
    autoRate: f.autoRate.checked,
    rateDate: ev.target.name === 'usdEur' ? null : before.rateDate,
    cond,
  });
  if (['basis', 'usdEur'].includes(ev.target.name) || ev.target.name?.startsWith('cond_')) recomputeAll();
  if (ev.target.name === 'lang') cardMem.clear();
  if (ev.target.name === 'autoRate' && s.autoRate) updateRate(true);
  toast('Einstellungen gespeichert');
});

async function updateRate(force = false) {
  const s = S();
  if (!s.autoRate) return;
  if (!force && s.rateDate === today()) return;
  const r = await api.fetchUsdEur();
  if (r) {
    store.saveSettings({ usdEur: Math.round(r.rate * 10000) / 10000, rateDate: today() });
    recomputeAll();
    if (current === 'settings') renderSettings();
  }
}

// ======================= Ereignisse =======================

$('#btnCamStart').addEventListener('click', startCamera);
$('#btnCamStop').addEventListener('click', stopCamera);
$('#btnShot').addEventListener('click', () => scanFrame());
$('#autoScan').addEventListener('change', (e) => {
  lastAutoId = null;
  if (e.target.checked) {
    if (!stream) startCamera();
    else scheduleAuto(300);
  } else clearTimeout(autoTimer);
});
$('#photoInput').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) scanPhoto(f);
});

$('#searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  $('#searchInput').blur();
  doSearch($('#searchInput').value);
});

// Karten öffnen (Treffer, Suche)
document.addEventListener('click', (e) => {
  const o = e.target.closest('[data-open]');
  if (o) {
    openCard(o.dataset.open, { lang: o.dataset.lang || S().lang });
    return;
  }
  const it = e.target.closest('[data-item]');
  if (it && !e.target.closest('#sheet')) {
    const item = store.getCollection().find((x) => x.uid === it.dataset.item);
    if (item) openCard(item.cardId, { lang: item.lang, item });
  }
});

$('#colFilter').addEventListener('input', debounce(renderCollection, 150));
$('#colSort').addEventListener('change', renderCollection);
$('#btnRefreshAll').addEventListener('click', refreshAll);

$('#view-board').addEventListener('click', async (e) => {
  const m = e.target.closest('[data-mode]');
  if (m) {
    boardMode = m.dataset.mode;
    return renderBoard();
  }
  const sb = e.target.closest('[data-sort]');
  if (sb) {
    const k = sb.dataset.sort;
    boardSort = { key: k, dir: boardSort.key === k ? -boardSort.dir : k === 'name' || k === 'set' ? 1 : -1 };
    return renderBoard();
  }
  if (e.target.id === 'btnPrint') {
    try {
      window.print();
    } catch {
      toast('Drucken wird hier nicht unterstützt');
    }
  }
  if (e.target.id === 'btnBoardRefresh') {
    location.hash = '#collection';
    setTimeout(refreshAll, 50);
  }
  if (e.target.id === 'btnBoardCsv') copyText(store.toCSV(), 'Liste als CSV kopiert');
  if (e.target.id === 'btnSetRetry') {
    setBoard = { sets: null, setId: '', rows: null };
    renderSetBoard();
  }
});
$('#view-board').addEventListener('change', (e) => {
  if (e.target.id === 'boMin') boardOpts.min = Math.max(0, parseFloat(e.target.value) || 0);
  if (e.target.id === 'boMarkup') boardOpts.markup = parseFloat(e.target.value) || 0;
  if (e.target.id === 'boRound') boardOpts.round = e.target.value;
  if (['boMin', 'boMarkup', 'boRound'].includes(e.target.id)) renderTiles(store.getCollection());
  if (e.target.id === 'setSel') loadSetCards(e.target.value);
});

$('#btnExport').addEventListener('click', () => download(store.exportJSON(), `kartenwert-backup-${today()}.json`, 'application/json'));
$('#btnCsv').addEventListener('click', () => download(store.toCSV(), `kartenwert-${today()}.csv`, 'text/csv'));
$('#importInput').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  try {
    const text = await f.text();
    const replace = store.getCollection().length ? await ask('Vorhandene Sammlung ersetzen? (Abbrechen = Einträge ergänzen)', 'Ersetzen') : false;
    const n = store.importJSON(text, replace ? 'replace' : 'merge');
    toast(`${n} Einträge eingespielt`);
    renderSettings();
  } catch (err) {
    toast('Backup konnte nicht gelesen werden: ' + err.message, 4000);
  }
});
$('#btnClear').addEventListener('click', async () => {
  if (!store.getCollection().length) return toast('Sammlung ist bereits leer');
  if (await ask('Wirklich die gesamte Sammlung löschen? Tipp: Vorher ein Backup erstellen.', 'Alles löschen')) {
    store.clearCollection();
    toast('Sammlung gelöscht');
    renderSettings();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && stream) stopCamera();
});

// ======================= Start =======================

loadNames().catch(() => console.warn('Namensliste nicht geladen'));
updateRate().catch(() => {});
route();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// für Tests
window.__kw = { store, api, parseOcr, guideInVideo };
