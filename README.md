# Zutatensuche Ungekocht

Rezeptübersicht mit Zutatensuche: Man sucht nach einer oder mehreren Zutaten (Textfeld oder
Zutaten-Chips), filtert nach Thema, und ein Klick auf ein Rezept öffnet das zugehörige
Rezept-PDF in OneDrive.

Die Seite wurde ursprünglich von Grok Bot als „Canvas“-Seite erstellt und unter
`zutatensuche-ungekocht-iaia.pages.grok.bot` veröffentlicht (Login-geschützt). Dieses Projekt
wurde aus der im Browser gespeicherten Seite rekonstruiert (siehe `original/`) und läuft
ohne Grok-Konto und ohne Login.

## Struktur

```
index.html          Einstiegsseite: lädt styles.css, die Runtime und app.js
app.js              App-Logik (React, als React.createElement(...) übersetzt) – wird ausgeführt
src/App.jsx         Dieselbe App-Logik als lesbares JSX (wird nicht direkt geladen)
data/recipes.json   Alle Rezeptdaten, Themen und Zutaten-Chips – hier Rezepte bearbeiten
styles.css          Basis-Styles des Canvas-Rahmens und Styles des Grok-UI-Kits
fonts/              Schriftarten XVF und XVF Mono (aus der gespeicherten Seite extrahiert)
vendor/
  canvas-runtime.js Grok-Canvas-Runtime: React 19 + Grok-UI-Kit (Page, Input, Select,
                    Section, Button, BackToTop, useGrokTheme …), unverändert übernommen
original/           Die unveränderten, im Browser gespeicherten Dateien
```

## Starten

Die Seite lädt `data/recipes.json` per `fetch`, deshalb muss sie über einen lokalen
Webserver laufen (Doppelklick auf `index.html` funktioniert nicht):

```bash
cd ~/Dev/rezepte
python3 -m http.server 8000
```

Dann im Browser öffnen: <http://localhost:8000/>

## Rezepte bearbeiten

In `data/recipes.json` steht pro Rezept ein Eintrag, eine Zeile:

| Feld         | Bedeutung                                                                 |
|--------------|---------------------------------------------------------------------------|
| `code`       | Rezeptnummer `TT-NNN` (TT = Themennummer), z. B. `01-001`                  |
| `title`      | Titel des Rezepts                                                          |
| `theme`      | Themennummer (siehe `themes`)                                              |
| `onedriveId` | ID des Rezept-PDFs in OneDrive (der Link wird daraus zusammengesetzt)       |
| `keywords`   | Suchbegriffe: kleingeschrieben, ohne Umlaute (`ae`, `oe`, `ue`), mit Leerzeichen getrennt |

- **Neues Rezept:** eine Zeile in `recipes` ergänzen (Komma am Ende der vorherigen Zeile nicht vergessen).
- **Zutaten-Chips** („Häufige Zutaten“) stehen unter `ingredientChips` mit `keys` (Suchbegriffe, auf die der Chip reagiert) und `cat` (Kategorie für die Farbe, siehe `ingredientCategories`).
- Das **Thema** ergibt sich normalerweise aus den ersten zwei Ziffern von `code`, wird aber aus dem Feld `theme` gelesen.
- Nach dem Speichern die Seite im Browser neu laden.

## Oberfläche ändern

- Direkt in `app.js` ändern (funktioniert ohne Werkzeuge, nach dem Neuladen sichtbar), **oder**
- in `src/App.jsx` (JSX, besser lesbar) ändern und danach übersetzen:
  ```bash
  npx esbuild src/App.jsx --jsx=transform --format=esm --outfile=app.js
  ```
  Achtung: Das überschreibt `app.js`. Nur eine der beiden Dateien bearbeiten.

Die UI-Bausteine (`Page`, `Input`, `Select`, `Section`, `Button`, `BackToTop`) und das Theme
(`useGrokTheme`) kommen aus `vendor/canvas-runtime.js`. Diese Datei ist ein fremdes,
gebündeltes Paket (React + Grok-Kit) und muss normalerweise nicht angefasst werden.

## Was vom Grok-Host entfernt wurde

- Der äussere Rahmen der Grok-Seite (Kopfzeile, Login-/Consent-Dialoge, Besucherzähler `POST /__cursor/view`).
- Der Sprach-/Übersetzungs-Loader (`/page-locales/...`).
- Die Weiterleitung von Link-Klicks über `window.open` (Schutzmechanismus des eingebetteten Frames). Die Rezept-Links haben bereits `target="_blank"` und öffnen sich normal im neuen Tab.
- Die Kommunikation mit dem Eltern-Fenster per `postMessage` (Lade-/Fehler-/Höhenmeldungen, Druck- und Scroll-Steuerung, „Page Buttons“/Connector-Aufrufe).
- Das eingebettete, gzip-komprimierte Bundle: Runtime und App-Code wurden daraus entpackt und als eigene Dateien abgelegt; die Rezeptdaten wurden aus dem App-Code in `data/recipes.json` ausgelagert.

`index.html` setzt nur noch ein kleines Ersatz-Objekt `window.__cursorCanvas` (Farbschema,
Kit-Einstellungen), das die Runtime erwartet.
