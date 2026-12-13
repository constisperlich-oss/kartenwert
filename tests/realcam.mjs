// Realistischer Kameratest: echte Kartenbilder (TCGdex) wie von einer iPad-Kamera gesehen
// (leicht verschoben, gedreht, unscharf, verrauscht, ungleichmäßig beleuchtet) gegen die echten APIs.
//   NODE_USE_ENV_PROXY=1 node tests/realcam.mjs [portrait|landscape] [kurze Seite, z. B. 1080] [Filter]
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { serve } from './serve.mjs';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(require('node:child_process').execSync('npm root -g').toString().trim() + '/playwright'); }

const ORIENT = process.argv[2] || 'portrait';
const SHORT = +(process.argv[3] || 1080);
const FILTER = process.argv[4] || '';
const LONG = Math.round((SHORT * 16) / 9);
const [VW, VH] = ORIENT === 'portrait' ? [SHORT, LONG] : [LONG, SHORT];
const VIEW = ORIENT === 'portrait' ? { width: 820, height: 1180 } : { width: 1180, height: 820 };
const CACHE = new URL('./.cache/', import.meta.url).pathname;
const OUT = new URL('./shots/', import.meta.url).pathname;
mkdirSync(CACHE, { recursive: true });
mkdirSync(OUT, { recursive: true });

// Querschnitt durch alle Epochen, Sprachen und Kartenarten
const CARDS = [
  ['de', 'sv05-025'], // Eisenblatt-ex
  ['de', 'sv03.5-006'], // Glurak-ex 151
  ['de', 'sv03.5-199'], // Glurak-ex Illustration (Vollbild)
  ['de', 'sv01-081'],
  ['de', 'sv08-057'],
  ['de', 'swsh9-123'],
  ['de', 'swsh12-001'],
  ['de', 'swsh11tg-TG05'],
  ['en', 'swsh11tg-TG05'],
  ['de', 'sm1-1'],
  ['de', 'sm7-20'],
  ['de', 'xy1-1'],
  ['de', 'bw1-1'],
  ['de', 'dp1-1'],
  ['en', 'base1-4'],
  ['en', 'ex7-100'],
  ['de', 'sv01-189'], // Trainer
].filter(([l, id]) => !FILTER || id.includes(FILTER));

const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
const launchOpts = (extra = []) => ({
  proxy: proxy ? { server: proxy, bypass: 'localhost,127.0.0.1' } : undefined,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...extra],
});

async function cardInfo(lang, id) {
  const f = CACHE + `${lang}-${id}.json`;
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  const r = await fetch(`https://api.tcgdex.net/v2/${lang}/cards/${id}`);
  if (!r.ok) throw new Error(`${id}: HTTP ${r.status}`);
  const c = await r.json();
  if (!c.image) throw new Error('kein Bild');
  const info = { id: c.id, name: c.name, localId: c.localId, image: c.image, set: c.set?.name };
  writeFileSync(f, JSON.stringify(info));
  return info;
}
async function cardImage(info, lang) {
  const f = CACHE + `${lang}-${info.id}.png`;
  if (!existsSync(f)) {
    const r = await fetch(info.image + '/high.png');
    if (!r.ok) throw new Error(`${info.id}: Bild HTTP ${r.status}`);
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  }
  return readFileSync(f).toString('base64');
}

const srv = await serve(8768);

// 1) Kalibrierung: wo liegt der Rahmen im Videobild?
const gen = await playwright.chromium.launch();
const gp = await gen.newPage();
const blank = Buffer.from(
  await gp.evaluate(([w, h]) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').fillStyle = '#555';
    c.getContext('2d').fillRect(0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.8).split(',')[1];
  }, [VW, VH]),
  'base64',
);
writeFileSync(CACHE + 'blank.mjpeg', Buffer.concat([blank, blank]));
let guide;
{
  const b = await playwright.chromium.launch(launchOpts(['--use-file-for-fake-video-capture=' + CACHE + 'blank.mjpeg']));
  const ctx = await b.newContext({ viewport: VIEW, permissions: ['camera'], ignoreHTTPSErrors: true });
  const p = await ctx.newPage();
  await p.goto('http://localhost:8768/#scan');
  await p.click('#btnCamStart');
  await p.waitForFunction(() => document.querySelector('#video').videoWidth > 0, null, { timeout: 15000 });
  await p.waitForTimeout(300);
  guide = await p.evaluate(() => window.__kw.guideInVideo());
  await b.close();
}
console.log(`Video ${VW}×${VH} (${ORIENT}), Rahmen im Video: ${Math.round(guide.w)}×${Math.round(guide.h)} px bei ${Math.round(guide.x)},${Math.round(guide.y)}`);

// Zufall mit festem Startwert (wiederholbar)
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

const results = [];
for (const [lang, id] of CARDS) {
  let info;
  try {
    info = await cardInfo(lang, id);
  } catch (e) {
    console.log(`– ${id}: übersprungen (${e.message})`);
    continue;
  }
  let png;
  try {
    png = await cardImage(info, lang);
  } catch (e) {
    console.log(`– ${id}: übersprungen (${e.message})`);
    continue;
  }
  const params = { s: 0.9 + rnd() * 0.1, dx: (rnd() - 0.5) * 0.06, dy: (rnd() - 0.5) * 0.05, rot: (rnd() - 0.5) * 0.07, blur: 0.6 + rnd() * 0.8, glare: rnd() };
  const jpg = await gp.evaluate(
    async ([png, VW, VH, g, P]) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + png;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = VW; c.height = VH;
      const x = c.getContext('2d');
      // Tisch
      const bg = x.createLinearGradient(0, 0, VW, VH);
      bg.addColorStop(0, '#7a6450'); bg.addColorStop(1, '#4c3d30');
      x.fillStyle = bg; x.fillRect(0, 0, VW, VH);
      // Karte
      const ch = g.h * P.s, cw = (ch * 63) / 88;
      x.save();
      x.translate(g.x + g.w / 2 + P.dx * g.w, g.y + g.h / 2 + P.dy * g.h);
      x.rotate(P.rot);
      x.filter = `blur(${P.blur * (ch / 1000)}px)`;
      x.drawImage(img, -cw / 2, -ch / 2, cw, ch);
      x.restore();
      x.filter = 'none';
      // ungleichmäßiges Licht + Spiegelung
      const l = x.createRadialGradient(VW * (0.2 + P.glare * 0.6), VH * 0.3, 10, VW * 0.5, VH * 0.5, Math.max(VW, VH));
      l.addColorStop(0, 'rgba(255,255,255,0.18)'); l.addColorStop(0.5, 'rgba(0,0,0,0)'); l.addColorStop(1, 'rgba(0,0,0,0.25)');
      x.fillStyle = l; x.fillRect(0, 0, VW, VH);
      // Sensorrauschen
      const im = x.getImageData(0, 0, VW, VH);
      for (let i = 0; i < im.data.length; i += 4) {
        const n = (Math.random() - 0.5) * 14;
        im.data[i] += n; im.data[i + 1] += n; im.data[i + 2] += n;
      }
      x.putImageData(im, 0, 0);
      return c.toDataURL('image/jpeg', 0.85).split(',')[1];
    },
    [png, VW, VH, guide, params],
  );
  const frame = Buffer.from(jpg, 'base64');
  const mj = CACHE + 'cam.mjpeg';
  writeFileSync(mj, Buffer.concat([frame, frame, frame]));
  writeFileSync(OUT + `realcam-${ORIENT}-${id}.jpg`, frame);
  if (process.env.GEN_ONLY) {
    writeFileSync(OUT + `realcam-${ORIENT}-guide.json`, JSON.stringify(guide));
    continue;
  }

  const b = await playwright.chromium.launch(launchOpts(['--use-file-for-fake-video-capture=' + mj]));
  const ctx = await b.newContext({ viewport: VIEW, permissions: ['camera'], ignoreHTTPSErrors: true, locale: 'de-DE' });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const t0 = Date.now();
  let r = { id, expect: info.id, name: info.name };
  try {
    await p.goto('http://localhost:8768/#scan');
    await p.evaluate((lang) => {
      const s = JSON.parse(localStorage.getItem('kw.settings.v1') || '{}');
      s.lang = lang;
      localStorage.setItem('kw.settings.v1', JSON.stringify(s));
    }, lang);
    await p.reload();
    if (await p.isChecked('#autoScan')) await p.click('#autoScan');
    await p.click('#btnCamStart');
    await p.waitForFunction(() => document.querySelector('#video').videoWidth > 0, null, { timeout: 15000 });
    await p.waitForTimeout(400);
    await p.click('#btnShot');
    await p.waitForFunction(
      () => !document.querySelector('#sheet').hidden || (document.querySelector('#scanResults').children.length && !document.querySelector('#camGuide').classList.contains('busy')) || document.querySelector('#scanStatus.err'),
      null,
      { timeout: 150000 },
    );
    await p.waitForTimeout(200);
    if (!results.length) {
      if (!(await p.locator('#sheet').isHidden())) {
        await p.screenshot({ path: OUT + `realcam-${ORIENT}-ui-detail.png` });
        await p.click('.sheet-x');
      }
      await p.evaluate(() => { document.querySelector('#ocrDebug').open = true; });
      await p.screenshot({ path: OUT + `realcam-${ORIENT}-ui.png`, fullPage: true });
    }
    r = {
      ...r,
      ...(await p.evaluate(() => {
        const cands = [...document.querySelectorAll('#scanResults .cand')].map((e) => e.dataset.open);
        return {
          sheet: document.querySelector('#sheet').hidden ? '' : document.querySelector('#sheetTitle')?.textContent,
          status: document.querySelector('#scanStatus').textContent,
          ocr: document.querySelector('#ocrInfo').textContent,
          cands,
          raw: window.__kw.last?.texts,
        };
      })),
    };
  } catch (e) {
    r.error = e.message.split('\n')[0];
    r.status = await p.textContent('#scanStatus').catch(() => '');
  }
  r.ms = Date.now() - t0;
  r.errors = errors;
  await b.close();
  const top = r.cands?.[0];
  r.hit = top === info.id;
  r.inList = r.cands?.includes(info.id);
  r.sure = !!r.sheet && r.hit;
  results.push(r);
  console.log(
    `${r.hit ? '✔' : r.inList ? '~' : '✘'} ${id.padEnd(13)} ${info.name.padEnd(22)} ${r.sure ? 'sicher ' : '       '}${(r.ms / 1000).toFixed(1)}s | ${r.ocr || '–'} | top: ${top || '–'}${r.error ? ' | ' + r.error : ''}${r.errors.length ? ' | JS: ' + r.errors[0] : ''}`,
  );
  if (!r.hit && process.env.DEBUG) console.log('   Status:', r.status, '\n   Name:', JSON.stringify(r.raw?.name), '\n   Alles:', JSON.stringify((r.raw?.all || '').slice(0, 400)));
}
await gen.close();
srv.close();
const n = results.length;
console.log(`\nTreffer: ${results.filter((r) => r.hit).length}/${n} · in Liste: ${results.filter((r) => r.inList).length}/${n} · sicher erkannt: ${results.filter((r) => r.sure).length}/${n}`);
writeFileSync(OUT + `realcam-${ORIENT}-${SHORT}.json`, JSON.stringify(results, null, 1));
