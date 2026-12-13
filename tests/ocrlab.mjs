// OCR-Labor: vergleicht Ausschnitt-/Modus-Varianten auf gespeicherten Kamerabildern (tests/shots/realcam-*.jpg)
//   node tests/ocrlab.mjs [portrait|landscape] [Filter]
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { serve } from './serve.mjs';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(require('node:child_process').execSync('npm root -g').toString().trim() + '/playwright'); }
const ORIENT = process.argv[2] || 'portrait';
const FILTER = process.argv[3] || '';
const SHOTS = new URL('./shots/', import.meta.url).pathname;
const guide = JSON.parse(readFileSync(SHOTS + `realcam-${ORIENT}-guide.json`, 'utf8'));
const files = readdirSync(SHOTS).filter((f) => f.startsWith(`realcam-${ORIENT}-`) && f.endsWith('.jpg') && f.includes(FILTER));

const srv = await serve(8769);
const b = await playwright.chromium.launch();
const p = await b.newPage();
p.on('console', (m) => m.type() === 'error' && console.log('console:', m.text()));
await p.goto('http://localhost:8769/');
for (const f of files) {
  const id = f.replace(`realcam-${ORIENT}-`, '').replace('.jpg', '');
  const b64 = readFileSync(SHOTS + f).toString('base64');
  const out = await p.evaluate(
    async ([b64, g]) => {
      const ocr = await import('/js/ocr.js');
      const rec = await import('/js/recognize.js');
      await rec.loadNames('/data/pokemon-names.json');
      const img = new Image();
      img.src = 'data:image/jpeg;base64,' + b64;
      await img.decode();
      // wie grabGuide
      const mx = g.w * 0.03, my = g.h * 0.02;
      const sx = Math.max(0, g.x - mx), sy = Math.max(0, g.y - my);
      const sw = Math.min(g.vw - sx, g.w + 2 * mx), sh = Math.min(g.vh - sy, g.h + 2 * my);
      const c = document.createElement('canvas');
      c.width = Math.round(sw); c.height = Math.round(sh);
      c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
      const t0 = performance.now();
      const r = await ocr.readCard(c, { full: false });
      const ms = Math.round(performance.now() - t0);
      const info = rec.parseOcr(r.nameText + '\n' + r.bottomText, r.nameText);
      return { ms, name: r.nameText, bottom: r.bottomText, nums: info.numbers.map((n) => n.num + '/' + n.total), names: info.names.slice(0, 3).map((n) => n.name), suffix: info.suffix, setCode: info.setCode, hp: info.hp, promos: info.promos };
    },
    [b64, guide],
  );
  console.log(`${id.padEnd(14)} ${String(out.ms).padStart(5)}ms  Nr: ${out.nums.join(',') || '–'}  Name: ${out.names.join(',') || '–'}  Suffix: ${out.suffix || '–'}  Set: ${out.setCode || '–'}  KP: ${out.hp || '–'}`);
  if (process.env.DEBUG) console.log('   name:', JSON.stringify(out.name), '\n   bottom:', JSON.stringify(out.bottom.slice(0, 300)));
}
await b.close();
srv.close();
