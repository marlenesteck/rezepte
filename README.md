# Rezeptsuche

Zutaten suchen, nach Thema filtern und das Rezept in OneDrive öffnen.

**[Seite öffnen](https://marlenesteck.github.io/rezepte/)**

| | |
| --- | --- |
| Suche | Begriff, Zutaten-Chip, Thema, Typ |
| Rezepte | [`data/recipes.json`](data/recipes.json) |
| PDFs | OneDrive, mit bestehendem Zugang |
| Bewertungen | Eigenes Konto, auf iPad, Handy und Laptop gleich |

## Bedienung

Ein oder mehrere Begriffe ins Suchfeld schreiben oder einen Zutaten-Chip wählen. Thema, Typ und Sortierung grenzen die Liste ein. Ein verknüpfter Titel öffnet das PDF in einem neuen Tab. Einträge ohne OneDrive-Link sind in der Liste markiert.

Auf dem Handy sind die Zutaten-Chips eingeklappt. Suche, Filter und Bewertungen bleiben erreichbar.

## Bewertungen

Daumen hoch und Daumen runter hängen am Konto unter «Ratings synchronisieren». Dieselbe E-Mail zeigt auf jedem Gerät dieselben Bewertungen.

1. **Registrieren** und E-Mail sowie Passwort setzen.
2. Den Link in der Bestätigungsmail öffnen.
3. **Anmelden.** Danach sind die Buttons aktiv.

Ohne Anmeldung bleiben Suche und Filter nutzbar. Ein neues Passwort kommt über die Wiederherstellung von Supabase.

Nur angemeldete Personen lesen und ändern Bewertungen, und nur die eigenen. Die Regeln stehen in [`supabase/setup.sql`](supabase/setup.sql). In `index.html` steht der öffentliche Schlüssel. Einen geheimen oder `service_role`-Schlüssel nie in die Website oder in dieses Repository eintragen.

## Rezept ergänzen

Einen Eintrag in [`data/recipes.json`](data/recipes.json) anlegen und die Seite neu laden. Die Live-Seite übernimmt die Änderung nach einem Push auf `main`.

| Feld | Inhalt |
| --- | --- |
| `code` | Nummer `TT-NNN`, zum Beispiel `01-001` |
| `title` | Titel |
| `theme` | Themennummer aus `themes` |
| `onedriveId` | Datei-ID in OneDrive |
| `pdfUrl` | Optionaler HTTPS-Link; hat Vorrang vor `onedriveId` |
| `keywords` | Suchwörter, klein, Umlaute als `ae` `oe` `ue` |
| `documentType` | `recipe`, `collection` oder `reference` |
| `formatStatus` | `standardized` oder `original` |

Zutaten-Chips stehen unter `ingredientChips` mit `keys` und `cat`. Sie erscheinen in der Kategorie aus `ingredientCategories`, innerhalb der Kategorie alphabetisch.

Regeln für neue PDFs: [docs/pdf-formatierungsregeln.md](docs/pdf-formatierungsregeln.md).

## Foto-Import

Auf dem eingerichteten Windows-Laptop startet **Neues Rezept aus Fotos erstellen** die lokale Verarbeitung. Die Fotos bleiben auf dem Gerät. Einrichtung und Ablauf: [docs/recipe-intake.md](docs/recipe-intake.md).

## Dateien

| Datei | Rolle |
| --- | --- |
| [`index.html`](index.html) | Seite |
| [`src/App.jsx`](src/App.jsx) | Oberfläche und Logik |
| [`app.js`](app.js) | Dieselbe App, vom Browser ausgeführt |
| [`styles.css`](styles.css) | Farben, Abstände, Handy-Layout |
| [`data/recipes.json`](data/recipes.json) | Rezepte, Themen, Suchbegriffe |
| [`supabase/setup.sql`](supabase/setup.sql) | Bewertungstabelle und Zugriffsregeln |

Änderungen an der Oberfläche in `src/App.jsx` vornehmen und danach übersetzen. Der Befehl schreibt `app.js` neu.

```bash
npm install
npm run build
```

`vendor/canvas-runtime.js` ist das gebündelte UI-Paket und bleibt unverändert.
