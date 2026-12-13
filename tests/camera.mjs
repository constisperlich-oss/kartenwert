// Test des Live-Kamera-Scans mit simulierter Kamera (Chromium Fake-Device mit Kartenbild)
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { serve } from './serve.mjs';
import { installMocks } from './mocks.mjs';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(require('node:child_process').execSync('npm root -g').toString().trim() + '/playwright'); }
const OUT = process.argv[2] || new URL('./shots/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

// 1) Kamerabild erzeugen: 1920x1080, Karte mittig mit ~84 % Bildhöhe, leicht gedreht, mit Rauschen
const gen = await playwright.chromium.launch();
const gp = await gen.newPage();
const jpg = await gp.evaluate(() => {
  const c = document.createElement('canvas');
  c.width = 1920; c.height = 1080;
  const g = c.getContext('2d');
  g.fillStyle = '#6b5b4b'; g.fillRect(0, 0, 1920, 1080); // Tisch
  const ch = 900, cw = ch * 63 / 88;
  g.save();
  g.translate(960, 540); g.rotate(-0.012);
  g.fillStyle = '#e8c23a'; g.fillRect(-cw / 2, -ch / 2, cw, ch);
  g.fillStyle = '#f7f1dc'; g.fillRect(-cw / 2 + 22, -ch / 2 + 22, cw - 44, ch - 44);
  const x0 = -cw / 2 + 40, y0 = -ch / 2;
  g.fillStyle = '#222';
  g.font = 'bold 15px Arial'; g.fillText('Basis', x0, y0 + 48);
  g.font = 'bold 44px Arial'; g.fillText('Pikachu', x0, y0 + 92);
  g.font = 'bold 20px Arial'; g.fillText('KP', x0 + 400, y0 + 88); g.font = 'bold 38px Arial'; g.fillText('60', x0 + 432, y0 + 92);
  g.fillStyle = '#c8b27a'; g.fillRect(x0, y0 + 115, cw - 80, 360);
  g.fillStyle = '#222'; g.font = '20px Arial'; g.fillText('Testangriff          20', x0 + 10, y0 + 560);
  g.font = 'bold 15px Arial'; g.fillText('MEW DE  025/165', x0, y0 + ch - 34);
  g.restore();
  // Rauschen
  const im = g.getImageData(0, 0, 1920, 1080);
  for (let i = 0; i < im.data.length; i += 4) { const n = (Math.random() - 0.5) * 18; im.data[i] += n; im.data[i + 1] += n; im.data[i + 2] += n; }
  g.putImageData(im, 0, 0);
  return c.toDataURL('image/jpeg', 0.9).split(',')[1];
});
await gen.close();
const frame = Buffer.from(jpg, 'base64');
const mjpeg = OUT + 'fake-cam.mjpeg';
writeFileSync(mjpeg, Buffer.concat([frame, frame, frame]));

// 2) App mit Fake-Kamera starten
const srv = await serve(8766);
const browser = await playwright.chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + mjpeg] });
const ctx = await browser.newContext({ viewport: { width: 1194, height: 834 }, permissions: ['camera'] });
await installMocks(ctx);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
let ok = true;
try {
  await page.goto('http://localhost:8766/#scan');
  await page.click('#btnCamStart');
  await page.waitForFunction(() => document.querySelector('#video').videoWidth > 0, null, { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: OUT + '11-camera.png' });
  await page.click('#btnShot');
  await page.waitForSelector('#sheet:not([hidden]) #sheetTitle', { timeout: 120000 });
  const t = await page.textContent('#sheetTitle');
  console.log((t.includes('Pikachu') ? '✔' : '✘') + ' Live-Scan erkennt: ' + t);
  console.log('  OCR: ' + (await page.textContent('#ocrInfo')));
  ok = t.includes('Pikachu');
  await page.screenshot({ path: OUT + '12-camera-hit.png' });
  // Auto-Scan: Sheet schließen, Auto-Scan an – gleiche Karte soll nicht sofort erneut aufgehen
  await page.click('.sheet-x');
  console.log(errors.length ? '✘ Fehler: ' + errors.join(' | ') : '✔ Keine JavaScript-Fehler');
  ok = ok && !errors.length;
} catch (e) {
  console.error('✘ Abbruch', e.message);
  console.log('  Status: ' + (await page.textContent('#scanStatus').catch(() => '')));
  await page.screenshot({ path: OUT + 'cam-error.png' });
  ok = false;
}
await browser.close();
srv.close();
process.exit(ok ? 0 : 1);
