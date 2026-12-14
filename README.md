# Rezeptsuche

Rezeptübersicht mit Zutatensuche: Man sucht nach einer oder mehreren Zutaten (Textfeld oder
Zutaten-Chips), filtert nach Thema, und ein Klick auf einen verknüpften Eintrag öffnet das
zugehörige PDF in OneDrive. Der Index umfasst Rezepte, Sammlungen und Referenzdokumente;
Einträge ohne verifizierten OneDrive-Link werden sichtbar markiert.

Die Seite wurde ursprünglich von Grok Bot als „Canvas“-Seite erstellt und unter
`zutatensuche-ungekocht-iaia.pages.grok.bot` veröffentlicht (Login-geschützt). Dieses Projekt
wurde aus der im Browser gespeicherten Seite rekonstruiert (siehe `original/`) und läuft
ohne Grok-Konto und ohne Login.

## Wo ist was / Links

| Was | Wo |
|-----|----|
| Live-Seite | <https://marlenesteck.github.io/rezepte/> |
| GitHub-Repo (Code und Daten) | <https://github.com/marlenesteck/rezepte> |
| GitHub-Pages-Einstellungen | <https://github.com/marlenesteck/rezepte/settings/pages> |
| Supabase-Dashboard (Projekt „rezepte“, Ref `lucqiyirhvjfyzhruoly`, Region Zürich, Free-Plan, Organisation „Marlene“) | <https://supabase.com/dashboard/project/lucqiyirhvjfyzhruoly> |
| Supabase: Benutzerkonten der Seite (Auth users) | <https://supabase.com/dashboard/project/lucqiyirhvjfyzhruoly/auth/users> |
| Supabase: Auth-URL-Konfiguration (Site URL, Redirect URLs) | <https://supabase.com/dashboard/project/lucqiyirhvjfyzhruoly/auth/url-configuration> |
| Supabase: Tabellen-Editor (`recipe_ratings`) | <https://supabase.com/dashboard/project/lucqiyirhvjfyzhruoly/editor> |

Die Anmeldung im Supabase-Dashboard erfolgt mit dem GitHub-Konto **marlenesteck** (Marlene als
Administratorin). Dieses Admin-Konto ist getrennt von den Benutzerkonten der Seite: Wer
Bewertungen speichern will, registriert sich auf der Seite unter „Ratings synchronisieren“ mit
E-Mail und Passwort. Diese Konten erscheinen im Dashboard unter **Auth users**.

### Was ändere ich wo?

| Ändern | Wo |
|--------|----|
| Rezepte, Titel, Themen, Suchbegriffe (`keywords`), Zutaten-Chips | [`data/recipes.json`](data/recipes.json) |
| Oberfläche und Logik (Suche, Filter, Sortierung, Bewertungen) | [`src/App.jsx`](src/App.jsx), danach mit `npm run build` neu übersetzen (erzeugt `app.js`; einmalig `npm install`) |
| Darstellung (Farben, Abstände, Handy-Layout) | [`styles.css`](styles.css) |
| Supabase-Projekt-URL und öffentlicher Schlüssel | [`index.html`](index.html), `window.__RECIPE_SUPABASE_CONFIG` |
| Datenbankschema und Zugriffsregeln (RLS) | [`supabase/setup.sql`](supabase/setup.sql); im Projekt angewendet als Migrationen `recipe_ratings_init` und `recipe_ratings_harden` |
| Anmeldung, E-Mail-Bestätigung, Site URL | Supabase-Dashboard → Authentication (siehe Links oben) |
| Veröffentlichung | Push auf `main` im GitHub-Repo; GitHub Pages liefert den Inhalt von `main` aus |

## Veröffentlichung und Zugriff

Das Repository enthält eine statische Seite, die GitHub Pages direkt ausliefern kann. Auf
iPad oder Handy ist dafür kein laufender Windows-Laptop und kein lokaler Server nötig. Der
Rezeptindex und die Such-Tags in `data/recipes.json` sind öffentlich einsehbar; die PDFs
liegen weiterhin in OneDrive und benötigen dort die passenden Zugriffsrechte.

Die statische Seite selbst liest keine lokalen Ordner. Auf dem eingerichteten Windows-Laptop
startet der Button «Neues Rezept aus Fotos erstellen» über den Protokoll-Handler
`rezepte-intake://` die lokale Verarbeitung (siehe Foto-Import unten). Ohne diesen Laptop
müssen neue Rezeptdaten manuell in `data/recipes.json` und per Push auf `main` erscheinen.
Ein lokaler Webserver ist für den normalen Betrieb der Live-Seite nicht erforderlich.

## Bewertungen und geräteübergreifende Synchronisierung

Die Bewertungen (👍/👎) werden nicht in `data/recipes.json` gespeichert, sondern pro
Benutzerkonto in der Supabase-Tabelle `public.recipe_ratings`. So sind sie auf PC, Handy und
iPad gleich, sobald man sich mit demselben Konto anmeldet.

**Stand: eingerichtet.** Das Supabase-Projekt „rezepte“ (`lucqiyirhvjfyzhruoly`, Zürich) ist
angelegt, die Tabelle mit Row Level Security (RLS) ist erstellt, und Projekt-URL sowie der
öffentliche Publishable Key (`sb_publishable_…`) stehen in `index.html` bei
`window.__RECIPE_SUPABASE_CONFIG`. Die Seite zeigt deshalb das Formular „Ratings
synchronisieren“ (Anmelden / Registrieren). Ohne Anmeldung sind die Bewertungs-Buttons
deaktiviert; Suche und Filter funktionieren immer.

Zugriffsregeln: Nur angemeldete Benutzer (`authenticated`) dürfen die Tabelle lesen und
ändern, und nur ihre eigenen Zeilen (`(select auth.uid()) = user_id`). Nicht angemeldete
Besucher (`anon`) haben keinen Zugriff auf die Tabelle. **Niemals** einen `service_role`- oder
Secret-Key in die Website oder dieses Repository eintragen; der Publishable Key ist öffentlich
und dafür vorgesehen.

**Bewertungen nutzen:**
1. Auf der Seite unter „Ratings synchronisieren“ auf **Registrieren** klicken, E-Mail und
   Passwort eingeben und **Konto erstellen** wählen.
2. Die Bestätigungs-E-Mail von Supabase öffnen und den Link anklicken (E-Mail-Bestätigung ist
   aktiviert).
3. Zurück auf der Seite mit derselben E-Mail und demselben Passwort **Anmelden**. Danach sind
   die 👍/👎-Buttons aktiv.

Auf allen Geräten dasselbe Konto verwenden. Beim Öffnen und erneuten Fokussieren der Seite
werden die Bewertungen geladen; Änderungen werden direkt gespeichert. Das Passwort kann nicht
auf der Website zurückgesetzt werden; dafür die Passwort-Wiederherstellung in Supabase Auth
verwenden.

### Neu aufsetzen (falls nötig)

1. Ein Supabase-Konto und ein Projekt erstellen. Unter **Authentication → URL Configuration**
   als Site URL `https://marlenesteck.github.io/rezepte/` eintragen und dieselbe URL als
   Redirect URL erlauben.
2. Im Supabase SQL Editor den Inhalt von [`supabase/setup.sql`](supabase/setup.sql) ausführen
   (Tabelle `recipe_ratings`, RLS, Policies nur für `authenticated`, kein Zugriff für `anon`).
3. Unter **Project Settings → API Keys** die Projekt-URL und den öffentlichen Publishable Key
   in `index.html` bei `window.__RECIPE_SUPABASE_CONFIG` eintragen und auf GitHub Pages
   veröffentlichen.

Supabase hat einen Free-Plan mit 0 $/Monat und begrenzten Kontingenten; inaktive Free-Projekte
können nach einer Woche pausiert werden. Aktuelle Bedingungen stehen auf der
[Supabase-Preisseite](https://supabase.com/pricing).

## Struktur

```
index.html          Einstiegsseite: lädt styles.css, die Runtime und app.js
app.js              App-Logik (React, als React.createElement(...) übersetzt) – wird ausgeführt
src/App.jsx         Dieselbe App-Logik als lesbares JSX (wird nicht direkt geladen)
data/recipes.json   516 Suchdatensätze, Themen und Zutaten-Chips – hier Einträge bearbeiten
supabase/setup.sql  Tabelle und RLS-Regeln für private Rezeptbewertungen
styles.css          Basis-Styles des Canvas-Rahmens und Styles des Grok-UI-Kits
fonts/              Schriftarten XVF und XVF Mono (aus der gespeicherten Seite extrahiert)
vendor/
  canvas-runtime.js Grok-Canvas-Runtime: React 19 + Grok-UI-Kit (Page, Input, Select,
                    Section, Button, BackToTop, useGrokTheme …), unverändert übernommen
original/           Die unveränderten, im Browser gespeicherten Dateien
```

## Einträge bearbeiten

In `data/recipes.json` steht pro Rezept, Sammlung oder Referenzdokument ein Eintrag:

| Feld         | Bedeutung                                                                 |
|--------------|---------------------------------------------------------------------------|
| `code`       | Rezeptnummer `TT-NNN` (TT = Themennummer), z. B. `01-001`                  |
| `title`      | Titel des Rezepts                                                          |
| `theme`      | Themennummer (siehe `themes`)                                              |
| `onedriveId` | Optionale ID des PDFs in OneDrive (nur bei verifiziertem Link)                 |
| `pdfUrl` | Optionaler direkter HTTPS-Link zum PDF; hat Vorrang vor `onedriveId` |
| `keywords`   | Suchbegriffe: kleingeschrieben, ohne Umlaute (`ae`, `oe`, `ue`), mit Leerzeichen getrennt |
| `documentType` | `recipe`, `collection` oder `reference`                                    |
| `formatStatus` | `standardized` oder `original`                                             |
| `pdfFileName` | Dateiname für Originaldokumente, sofern vorhanden                          |

- **Neues Rezept:** eine Zeile in `recipes` ergänzen (Komma am Ende der vorherigen Zeile nicht vergessen).
- **Zutaten-Chips** („Häufige Zutaten“) stehen unter `ingredientChips` mit `keys` (Suchbegriffe, auf die der Chip reagiert) und `cat` (Kategorie für die Farbe, siehe `ingredientCategories`).
- Die Buttons werden automatisch nach der Reihenfolge in `ingredientCategories` gruppiert und innerhalb jeder Kategorie alphabetisch sortiert. Neue Chips brauchen daher nur die passende `cat`-Zuordnung.
- Das **Thema** ergibt sich normalerweise aus den ersten zwei Ziffern von `code`, wird aber aus dem Feld `theme` gelesen.
- Nach dem Speichern die Seite im Browser neu laden.

## Herkunft der Such-Tags

Die `keywords` verbinden die ursprünglichen Suchbegriffe mit normalisierten Zutaten-Tags aus
den 420 standardisierten Rezept-PDFs und weiteren indexierten Originaldokumenten. Der Index
enthält 516 Einträge: 487 Rezepte, 15 Sammlungen und 14 Referenzdokumente. Insgesamt 250
Rezeptdatensätze tragen den vorsichtig geprüften Ernährungs-Tag `vegetarisch`; davon stammen
11 aus den zusätzlich indexierten Originalen. Die Prüfung basiert auf den vorhandenen
PDF-Zutaten; sie kann nicht ausgewiesene Produktbestandteile nicht berücksichtigen und ist
keine Garantie für spezielle Ernährungsanforderungen.

Die Zutaten-Chips wurden um 28 häufige Begriffe erweitert; die Kategorie „Backen & Vorrat“
enthält passende zusätzliche Chips. Die Anwendung sucht weiterhin mit derselben Logik in
Titeln und `keywords`. Die Regeln und Prüfpunkte für künftig erstellte Rezept-PDFs stehen in
[docs/pdf-formatierungsregeln.md](docs/pdf-formatierungsregeln.md).

## Lokaler Foto-Import

Für den Foto-Import auf dem Windows-Laptop und den lokalen Review-Import siehe
[docs/recipe-intake.md](docs/recipe-intake.md). Auf dem konfigurierten Windows-Laptop startet der
Button «Neues Rezept aus Fotos erstellen» ein deutsches Terminal: lokale OCR (PaddleOCR, danach
Windows-OCR/Tesseract), PDF im OneDrive-Sync-Ordner, privater Link per einmaliger Microsoft-
Anmeldung (Graph-Refresh-Token unter `%APPDATA%\Rezepte`), Update von `data/recipes.json` und
Push nach `main`. Fotos bleiben lokal. Supabase (nur Bewertungen) wird nicht geändert. Einrichtung
mit `tools/recipe-intake/Setup-RecipeIntake.ps1`.

## Sortierung und Typ-Filter

- **Sortierung** (Auswahl „Sortierung“ über der Ergebnisliste):
  - `Rezeptnummer` (Standard): nach `code` aufsteigend, also `01-001`, `01-002`, … `13-029`.
    Dadurch erscheinen auch die später ergänzten Einträge an ihrer richtigen Stelle.
  - `Titel A–Z`: alphabetisch nach Titel (deutsch, Gross-/Kleinschreibung egal).
  - `Thema`: nach Thema, innerhalb eines Themas nach Rezeptnummer.
  - `Bewertung`: zuerst 👍 (Like), dann Einträge ohne Bewertung, zuletzt 👎 (Dislike);
    innerhalb einer Gruppe nach Rezeptnummer. Ohne Bewertungen entspricht das der Rezeptnummer.
- **Typ-Filter** („Typ“: Alle / Rezepte / Sammlungen / Referenzen): Der Typ stammt aus dem Feld
  `documentType` in `data/recipes.json`. Fehlt das Feld (die ursprünglichen 420 Rezepte),
  gilt der Eintrag als `recipe`. Insgesamt: 487 Rezepte (`recipe` oder ohne Feld),
  15 Sammlungen (`collection`), 14 Referenzen (`reference`) = 516. Die Zahlen in der Auswahl
  berücksichtigen die aktuelle Suche, das Thema und die Zutaten-Chips.
- Der doppelte Eintrag `13-030` „Pilzrezepte (Kopie 2)“ (Duplikat von `13-025`) wurde aus
  `data/recipes.json` entfernt.

Über der Ergebnistabelle stehen „N Treffer“ (links) und „Dislikes ausblenden“ (rechts) in einer
einzigen Zeile ohne Rahmen.

**Einzeilige Ergebniszeilen:** Jede Ergebniszeile ist eine einzige Zeile: Rezeptname, dahinter
die Rezeptnummer klein und gedämpft (z. B. „Ajvar-Sauce mit roten Linsen 01-001“). Auf dem
Desktop folgt bei Sammlungen/Referenzen/Originalen noch der Hinweis „Sammlung · Original“.
Ist ein Titel zu lang, wird er mit „…“ gekürzt; der vollständige Titel (mit Nummer und Hinweis)
steht im Tooltip (`title`). Auf dem Handy entfallen der Hinweis und die frühere Themenzeile.
Die früher bei einer Suche angezeigten Treffer-Stichwörter unter dem Titel werden nicht mehr
angezeigt, damit die Zeilen einzeilig bleiben.

Die Ergebnistabelle hat keinerlei Linien oder Rahmen mehr (kein äusserer Rahmen, keine Linien
zwischen Zeilen oder Spalten). Zur besseren Lesbarkeit sind die Zeilen sehr dezent im
Wechsel eingefärbt (Zebrastreifen) und werden beim Überfahren mit der Maus leicht hervorgehoben.

## Handy-Ansicht (bis 640 px Breite)

Suche, Thema, Typ und Sortierung stehen oben. Die Zutaten-Chips („Häufige Zutaten“) sind
eingeklappt und lassen sich über einen Knopf ein- und ausblenden; der Knopf zeigt die Anzahl
ausgewählter Chips. In der Ergebnisliste entfällt die Spalte „Thema“. Die Bewertungs-Buttons sind
40 × 40 px gross.

## Favicon

`index.html` verweist auf verkleinerte Versionen von `data/Rezepte-Wiki.ico` (Original,
unverändert): `data/favicon.ico` (16/32/48 px), `data/icon-192.png` (192 × 192 px) und
`data/apple-touch-icon.png` (180 × 180 px, Symbol auf dem iPad-/iPhone-Home-Bildschirm).

## Oberfläche ändern

- Direkt in `app.js` ändern (funktioniert ohne Werkzeuge, nach dem Neuladen sichtbar), **oder**
- in `src/App.jsx` (JSX, besser lesbar) ändern und danach übersetzen:
  ```bash
  npm run build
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
