# Kartenwert – Pokémon-Karten scannen, bewerten, sammeln

Eine iPad-App (Web-App/PWA), die Pokémon-Sammelkarten per Kamera erkennt, den Marktpreis bestimmt
und eine digitale Sammlung mit Preistafel führt. Läuft in Safari und lässt sich wie eine normale App
auf den Home-Bildschirm legen. Kein Mac, kein App Store nötig.

## Funktionen

- **Scannen:** Kamera mit Ausrichtungsrahmen, „Erkennen“ oder **Auto-Scan**, alternativ **Foto wählen**
  (auch direkt mit der Kamera-App aufnehmen). Die Texterkennung läuft komplett auf dem iPad; es werden keine Bilder hochgeladen.
- **Erkennung aller Kartenarten** von 1999 bis heute (Live getestet: 185 von 190 Zufallskarten aus 39 Sets auf Platz 1):
  - Normale Nummern `4/102`, `006/165`, Secret Rares `199/165`
  - Unterserien `TG05/TG30`, `GG01/GG70`, `SV49/SV94`, `SV001/SV122`, `RC5/RC32`, `AR1/AR9`, `SL1/SL11`, `H10/H32`, `SH5`
  - Promos `SWSH050`, `SM60`, `XY120`, `BW45`, `DP05`, `HGSS18`, `SVP 045`, `MEP 012`
  - Set-Kürzel mit Sprache (`MEW DE`), Namenszusatz (ex/GX/V/VMAX/VSTAR) und Copyright-Jahr unterscheiden Neuauflagen
  - Deutsche **und** englische Datenbank: Sets, die es nicht auf Deutsch gibt (z. B. Base Set 2, Gym, POP-Serien), werden auf Englisch gefunden
  - Trainer- und Energiekarten über den Namen
  - Rückfallebene: zweite Datenbank (pokemontcg.io)
- **Preise:** Cardmarket-Preisführer (Trend, Ø 1/7/30 Tage, Ab-Preis) und TCGplayer (Marktpreis in USD → EUR zum EZB-Kurs).
  Daraus ein **kombinierter Schätzwert** mit **Verlässlichkeit 0–100** und Begründung (z. B. „Quellen weichen ab“, „Daten 10 Tage alt“).
  Varianten Normal / Holo / Reverse Holo / 1. Edition (mit eigenen Cardmarket-Produkten), Zustand NM–Poor mit einstellbaren Abschlägen.
  Links zur Gegenprüfung auf Cardmarket und TCGplayer.
- **Sammlung:** Anzahl, Zustand, Sprache, Kaufpreis, Notiz; Gesamtwert, Gewinn ggü. Kaufpreis, Filter/Sortierung, „Preise aktualisieren“.
- **Preistafel:**
  - *Liste* – alle Karten mit Einzel-/Gesamtwert, 30-Tage-Trend, Verlässlichkeit, Wertverlauf der Sammlung
  - *Tafel* – große Kacheln mit Preis-Schildern, Aufschlag in %, Runden, Mindestwert, **Drucken** (z. B. für einen Verkaufsstand)
  - *Set-Preise* – alle Karten eines beliebigen Sets nach Wert sortiert, Besitz markiert
- **Daten:** Backup als JSON (über „Teilen → In Dateien sichern“), Wiederherstellen, CSV-Export (Numbers/Excel).

## Aufs iPad bringen

Die Kamera funktioniert im Browser nur über **https**. Die App muss deshalb einmal im Internet abgelegt werden.
Das ist kostenlos, und danach läuft sie dauerhaft:

**Variante A – Netlify Drop (am einfachsten, ca. 2 Minuten, am Computer):**
1. ZIP entpacken.
2. <https://app.netlify.com/drop> öffnen und den Ordner `kartenwert` in das Feld ziehen (kostenloses Konto nötig).
3. Den angezeigten Link (`https://….netlify.app`) auf dem iPad in **Safari** öffnen.

**Variante B – GitHub Pages:** Neues Repository anlegen, alle Dateien hochladen,
unter *Settings → Pages* „Deploy from branch“ wählen. Dann den Link `https://<name>.github.io/<repo>/` in Safari öffnen.

**Dann auf dem iPad:** In Safari auf **Teilen → Zum Home-Bildschirm**. Ab dann startet Kartenwert wie eine App,
im Vollbild und mit dauerhaft gespeicherten Daten. Beim ersten Scan einmal den Kamerazugriff erlauben.
Die Texterkennung lädt beim ersten Mal ca. 8 MB und ist danach offline verfügbar.

## Tipps für gute Erkennung

- Karte flach auf einen ruhigen Untergrund legen, das iPad parallel halten und die Karte den Rahmen ausfüllen lassen.
- **iPad hochkant halten**: Dann wird die Karte mit deutlich mehr Pixeln erfasst und die kleine Kartennummer ist besser lesbar.
- Unter „Was hat die Kamera gelesen?“ siehst du den Ausschnitt und den erkannten Text – ist die Karte darauf unscharf oder abgeschnitten, näher ran bzw. besser ausrichten.
- Spiegelungen vermeiden (Holo-Karten leicht kippen). Wichtig sind der **Name oben** und die **Nummer unten**.
- Bei „unsicher“ werden mehrere Treffer gezeigt. Einfach die richtige Karte antippen.
- Für beste Qualität „Foto wählen → Foto aufnehmen“ nutzen (volle Kameraauflösung).

## Grenzen (ehrlich)

- **Japanische, koreanische und chinesische Karten:** Die Nummer wird erkannt, der Name nicht. Dafür in den Einstellungen die
  Kartensprache umstellen. Für asiatische Ausgaben liefern die Preisquellen oft keine Preise.
- Sehr seltene Promos, Staff- oder Prerelease-Stempel und Fehldrucke haben teils keine eigenen Preisdaten. Die App zeigt das an
  und verlinkt Cardmarket/TCGplayer zur Prüfung.
- Wizards-Promos (Nummer im schwarzen Stern) werden über den Namen gefunden; die richtige Karte steht dann in der Trefferliste.
- Die Preise sind Marktschätzungen der Quellen (Cardmarket gilt für alle Sprachen/Zustände gemischt, TCGplayer für den US-Markt).
  Gradings (PSA/BGS) werden nicht bewertet.
- Die Sammlung liegt nur auf diesem iPad → regelmäßig **Backup erstellen**.

## Technik

- Reines HTML/CSS/JavaScript ohne Build-Schritt; Texterkennung: Tesseract.js (lokal in `vendor/`), Sprachdaten Deutsch + Englisch.
- Datenquellen: [TCGdex](https://tcgdex.dev) (Karten mehrsprachig, Cardmarket- und TCGplayer-Preise über Produkt-IDs),
  [pokemontcg.io](https://pokemontcg.io) (zweite Quelle und Gegenprüfung), [Frankfurter](https://frankfurter.dev) (EZB-Wechselkurs).
- Läuft ab iPadOS 15; Offline-Start über Service Worker.

### Tests

```bash
npm test                                   # Unit-Tests (Parser, Preislogik, Kandidatensuche)
node tests/e2e.mjs                         # Browser-Test aller Ansichten inkl. echter Texterkennung (Playwright, Attrappen-APIs)
node tests/camera.mjs                      # Live-Kamera-Scan mit simulierter Kamera
NODE_USE_ENV_PROXY=1 node tests/realcam.mjs portrait 1080  # echte Kartenbilder wie von der iPad-Kamera gesehen
NODE_USE_ENV_PROXY=1 node tests/live.mjs 5 # Erkennungsquote gegen die echten Datenbanken (Internet nötig)
```

*Privates Hilfsmittel, ohne Verbindung zu Nintendo, The Pokémon Company, Cardmarket oder TCGplayer.*
