// End-to-End-Test im echten Browser (Chromium/Playwright) mit nachgebildeten APIs.
// Aufruf: node tests/e2e.mjs [Screenshot-Ordner]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { serve } from './serve.mjs';
import { installMocks } from './mocks.mjs';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(require('node:child_process').execSync('npm root -g').toString().trim() + '/playwright'); }
const { chromium } = playwright;

const OUT = process.argv[2] || new URL('./shots/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const PORT = 8765;
const BASE = `http://localhost:${PORT}/`;

const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? '✔' : '✘'} ${name}${extra ? ' – ' + extra : ''}`);
}

const srv = await serve(PORT);
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1194, height: 834 }, deviceScaleFactor: 1, locale: 'de-DE', hasTouch: true });
const apiLog = [];
await installMocks(context, apiLog);
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

try {
  // ---- Start ----
  await page.goto(BASE + '#scan');
  await page.waitForSelector('#view-scan:not([hidden])');
  check('Startseite „Scannen“ sichtbar', await page.isVisible('#btnCamStart'));
  await page.screenshot({ path: OUT + '01-scan.png' });

  // ---- Suche nach Name ----
  await page.goto(BASE + '#search');
  await page.fill('#searchInput', 'Glurak');
  await page.click('#searchForm button[type=submit]');
  await page.waitForSelector('#searchResults .tile');
  const n = await page.locator('#searchResults .tile').count();
  check('Namenssuche liefert Treffer', n === 3, n + ' Karten');
  await page.screenshot({ path: OUT + '02-search.png' });

  // ---- Detail + Preis ----
  await page.locator('#searchResults .tile', { hasText: '151 · 006' }).click();
  await page.waitForSelector('#sheet:not([hidden]) .pricebox .big');
  await page.waitForTimeout(400); // pokemontcg.io-Anreicherung
  const big = await page.textContent('.pricebox .big');
  check('Detail zeigt Schätzwert', /\d+,\d{2}\s*€/.test(big), big);
  const level = await page.textContent('.pricebox .tag');
  check('Verlässlichkeit wird angezeigt', /verlässlich|mittel|unsicher/.test(level), level);
  const srcTxt = await page.textContent('#priceArea .hint');
  check('Beide Quellen zusammengeführt', /TCGdex/.test(srcTxt) && /pokemontcg/.test(srcTxt), srcTxt.slice(0, 120));
  await page.screenshot({ path: OUT + '03-detail.png' });

  // Zustand ändern → Preis sinkt
  const v1 = parseFloat(big.replace(/[^\d,]/g, '').replace(',', '.'));
  await page.click('#condChips [data-cond="LP"]');
  const v2 = parseFloat((await page.textContent('.pricebox .big')).replace(/[^\d,]/g, '').replace(',', '.'));
  check('Zustand „LP“ senkt den Wert', v2 < v1 && Math.abs(v2 - v1 * 0.55) < 0.05, `${v1} → ${v2}`);
  await page.click('#condChips [data-cond="NM"]');

  // Hinzufügen
  await page.fill('#addForm [name=qty]', '2');
  await page.fill('#addForm [name=buy]', '3.50');
  await page.click('#addForm button[type=submit]');
  await page.waitForSelector('#sheet', { state: 'hidden' });
  check('Toast nach Hinzufügen', /hinzugefügt/.test(await page.textContent('#toast')));

  // Zweite Karte: Pikachu Reverse
  await page.fill('#searchInput', 'Pikachu');
  await page.click('#searchForm button[type=submit]');
  await page.waitForSelector('#searchResults .tile');
  await page.locator('#searchResults .tile').first().click();
  await page.waitForSelector('#varChips [data-variant="reverse"]');
  await page.click('#varChips [data-variant="reverse"]');
  const rv = await page.textContent('.pricebox .big');
  check('Reverse-Holo-Preis unterscheidet sich', /2,\d\d/.test(rv), rv);
  await page.click('#addForm button[type=submit]');
  await page.waitForSelector('#sheet', { state: 'hidden' });

  // ---- Suche per Nummer ----
  await page.fill('#searchInput', '006/165');
  await page.click('#searchForm button[type=submit]');
  await page.waitForSelector('#searchResults .tile');
  const firstNum = await page.locator('#searchResults .tile .t').first().textContent();
  check('Suche per Nummer 006/165 findet Glurak-ex', firstNum.includes('Glurak-ex'), firstNum);
  const owned = await page.locator('#searchResults .tile .qty').first().textContent().catch(() => '');
  check('Besitz-Markierung in Suchergebnissen', owned.includes('2'), owned);

  // ---- Sammlung ----
  await page.goto(BASE + '#collection');
  await page.waitForSelector('#colGrid .tile');
  const tiles = await page.locator('#colGrid .tile').count();
  check('Sammlung enthält 2 Einträge', tiles === 2, String(tiles));
  const total = await page.textContent('.kpi.hero .v');
  check('Gesamtwert berechnet', /\d/.test(total), total);
  await page.screenshot({ path: OUT + '04-collection.png' });
  await page.click('#btnRefreshAll');
  await page.waitForFunction(() => /aktualisiert/.test(document.querySelector('#colStatus').textContent), null, { timeout: 15000 });
  check('Preise aktualisieren', /Alle Preise aktualisiert/.test(await page.textContent('#colStatus')), await page.textContent('#colStatus'));

  // Eintrag öffnen und bearbeiten
  await page.locator('#colGrid .tile', { hasText: 'Pikachu' }).click();
  await page.waitForSelector('#itemForm');
  await page.fill('#itemForm [name=qty]', '3');
  await page.click('#itemForm button[type=submit]');
  await page.waitForSelector('#sheet', { state: 'hidden' });
  const qtyBadge = await page.locator('#colGrid .tile', { hasText: 'Pikachu' }).locator('.qty').textContent();
  check('Anzahl bearbeitet', qtyBadge.includes('3'), qtyBadge);

  // ---- Preistafel ----
  await page.goto(BASE + '#board');
  await page.waitForSelector('.board-table tbody tr');
  check('Preistafel-Liste', (await page.locator('.board-table tbody tr').count()) === 2);
  await page.screenshot({ path: OUT + '05-board.png', fullPage: true });
  await page.click('[data-sort="name"]');
  const firstRow = await page.locator('.board-table tbody tr .nm').first().textContent();
  check('Sortierung nach Name', firstRow.startsWith('Glurak'), firstRow);
  await page.click('[data-mode="tiles"]');
  await page.waitForSelector('.ptile');
  await page.fill('#boMarkup', '10');
  await page.dispatchEvent('#boMarkup', 'change');
  await page.selectOption('#boRound', '1');
  const pr = await page.locator('.ptile .pr').first().textContent();
  check('Tafel mit Aufschlag + Rundung', /,00\s*€/.test(pr), pr);
  await page.screenshot({ path: OUT + '06-tafel.png' });
  await page.click('[data-mode="set"]');
  await page.waitForSelector('#setSel');
  await page.selectOption('#setSel', 'sv03.5');
  await page.waitForSelector('#boardBody .board-table tbody tr');
  check('Set-Preistafel lädt Karten', (await page.locator('#boardBody .board-table tbody tr').count()) === 4);
  const topSet = await page.locator('#boardBody .board-table tbody tr .nm').first().textContent();
  check('Set-Preistafel nach Wert sortiert', topSet.includes('Glurak-ex'), topSet);
  await page.screenshot({ path: OUT + '07-setpreise.png' });

  // ---- Einstellungen ----
  await page.goto(BASE + '#settings');
  await page.waitForSelector('#settingsForm');
  const rate = await page.inputValue('#settingsForm [name=usdEur]');
  check('Wechselkurs automatisch geladen', rate === '0.9123', rate);
  await page.selectOption('#settingsForm [name=basis]', 'cm-low');
  const lowVal = await page.evaluate(() => window.__kw.store.getCollection().find((i) => i.name === 'Glurak-ex').est.value);
  check('Preisbasis „Ab-Preis“ wirkt sofort', Math.abs(lowVal - 4.8 * 0.7) < 0.2, String(lowVal));
  await page.selectOption('#settingsForm [name=basis]', 'auto');
  await page.screenshot({ path: OUT + '08-settings.png', fullPage: true });

  // Backup-Roundtrip
  const json = await page.evaluate(() => window.__kw.store.exportJSON());
  const parsed = JSON.parse(json);
  check('Backup enthält Sammlung', parsed.collection.length === 2);

  // ---- Scan per Foto (echte Texterkennung) ----
  await page.goto(BASE + '#scan');
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1260; c.height = 1760;
    const g = c.getContext('2d');
    g.fillStyle = '#f2d14b'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#fbf7ea'; g.fillRect(50, 50, 1160, 1660);
    g.fillStyle = '#222'; g.font = 'bold 34px Arial'; g.fillText('Phase 2', 90, 110);
    g.font = 'bold 92px Arial'; g.fillText('Glurak-ex', 90, 200);
    g.font = 'bold 40px Arial'; g.fillText('KP', 900, 190); g.font = 'bold 80px Arial'; g.fillText('330', 970, 200);
    g.fillStyle = '#9aa7c7'; g.fillRect(90, 240, 1080, 700);
    g.fillStyle = '#222'; g.font = '40px Arial'; g.fillText('Testangriff      180+', 110, 1100);
    g.font = '30px Arial'; g.fillText('Schwäche  ×2      Resistenz      Rückzug', 110, 1500);
    g.font = '26px Arial'; g.fillText('Illus. Testillustrator', 90, 1640);
    g.font = 'bold 30px Arial'; g.fillText('MEW DE  006/165', 90, 1690);
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.setInputFiles('#photoInput', { name: 'karte.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForSelector('#sheet:not([hidden]) .pricebox', { timeout: 120000 });
  const title = await page.textContent('#sheetTitle');
  check('Foto-Scan erkennt Karte automatisch', title.includes('Glurak-ex'), title);
  const ocrInfo = await page.textContent('#ocrInfo');
  check('OCR liest Nummer und Set', /006\/165|6\/165/.test(ocrInfo) && /MEW/.test(ocrInfo), ocrInfo);
  await page.click('.sheet-x');
  await page.screenshot({ path: OUT + '09-scan-result.png' });

  // ---- Kleiner Bildschirm (iPad hochkant / Split View) ----
  await page.setViewportSize({ width: 744, height: 1133 });
  await page.goto(BASE + '#collection');
  await page.waitForSelector('#colGrid .tile');
  await page.screenshot({ path: OUT + '10-portrait.png' });
  const navPos = await page.evaluate(() => getComputedStyle(document.querySelector('#nav')).position);
  check('Hochformat: Navigation unten', navPos === 'fixed');
} catch (e) {
  console.error('Testabbruch:', e);
  results.push({ name: 'Ablauf', ok: false });
  await page.screenshot({ path: OUT + 'error.png' }).catch(() => {});
} finally {
  const relevant = errors.filter((e) => !/favicon|net::ERR/.test(e));
  check('Keine JavaScript-Fehler', relevant.length === 0, relevant.join(' | '));
  await browser.close();
  srv.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} Prüfungen bestanden`);
  process.exit(failed ? 1 : 0);
}
