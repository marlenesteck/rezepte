# Zutatensuche Ungekocht

Rezeptübersicht mit Zutatensuche: Man sucht nach einer oder mehreren Zutaten (Textfeld oder
Zutaten-Chips), filtert nach Thema, und ein Klick auf einen verknüpften Eintrag öffnet das
zugehörige PDF in OneDrive. Der Index umfasst Rezepte, Sammlungen und Referenzdokumente;
Einträge ohne verifizierten OneDrive-Link werden sichtbar markiert.

Die Seite wurde ursprünglich von Grok Bot als „Canvas“-Seite erstellt und unter
`zutatensuche-ungekocht-iaia.pages.grok.bot` veröffentlicht (Login-geschützt). Dieses Projekt
wurde aus der im Browser gespeicherten Seite rekonstruiert (siehe `original/`) und läuft
ohne Grok-Konto und ohne Login.

## Veröffentlichung und Zugriff

Das Repository enthält eine statische Seite, die GitHub Pages direkt ausliefern kann. Auf
iPad oder Handy ist dafür kein laufender Windows-Laptop und kein lokaler Server nötig. Der
Rezeptindex und die Such-Tags in `data/recipes.json` sind öffentlich einsehbar; die PDFs
liegen weiterhin in OneDrive und benötigen dort die passenden Zugriffsrechte.

Die statische Seite kann nicht auf lokale OneDrive-Ordner zugreifen oder PowerShell-Skripte
starten. Neue Rezeptdaten müssen daher am PC in den Index übernommen und anschliessend ins
GitHub-Pages-Repository veröffentlicht werden. Der frühere lokale Importprozess liegt im
ignorierten Archivordner innerhalb dieses Repositorys. Ein lokaler Webserver ist für den
Betrieb nicht erforderlich.

## Bewertungen und geräteübergreifende Synchronisierung

Die Bewertungen werden nicht in `data/recipes.json` gespeichert. Für den Sync zwischen PC,
Handy und iPad benötigt die statische GitHub-Pages-Seite ein eigenes Supabase-Projekt und
einen Login. Ohne diese einmalige Einrichtung bleiben die Suchfunktionen verfügbar, die
Rating-Buttons sind aber nicht nutzbar.

1. Ein Supabase-Konto und ein Projekt erstellen. In **Authentication → URL Configuration**
   als Site URL `https://marlenesteck.github.io/rezepte/` eintragen und dieselbe URL als
   Redirect URL erlauben.
2. Im Supabase SQL Editor den Inhalt von [`supabase/setup.sql`](supabase/setup.sql) ausführen.
   Die Tabelle speichert pro angemeldetem Konto und Rezept genau ein `like` oder `dislike`.
   Row Level Security (RLS) beschränkt Lesen und Ändern auf das eigene Konto.
3. Unter **Project Settings → API Keys** die Projekt-URL und den öffentlichen Client-Key
   (`anon`/Publishable Key) kopieren und in `index.html` bei
   `window.__RECIPE_SUPABASE_CONFIG` eintragen. **Niemals** einen `service_role`-Key in die
   Website eintragen oder veröffentlichen.
4. Die geänderte Seite auf GitHub Pages veröffentlichen. Auf allen Geräten mit demselben
   E-Mail-/Passwort-Konto anmelden. Beim Öffnen und erneuten Fokussieren werden die Ratings
   vom Backend geladen; Änderungen werden direkt gespeichert.

E-Mail-Bestätigung kann in Supabase Auth aktiviert sein. In diesem Fall nach der Registrierung
die Bestätigungs-E-Mail öffnen und sich danach anmelden. Nutzerkonten und Ratings sind pro
Login getrennt. Das Passwort kann nicht von dieser Website zurückgesetzt werden; dafür die
Passwort-Wiederherstellung in Supabase Auth verwenden.

Supabase listet einen Free-Tier mit 0 $/Monat und begrenzten Kontingenten; inaktive Free-Projekte
können nach einer Woche pausiert werden. Bedingungen und Limits können sich ändern; aktuelle
Angaben stehen auf der [Supabase-Preisseite](https://supabase.com/pricing). Das Konto/Projekt
und die Eintragung der Konfiguration muss die Betreiberin selbst vornehmen; die Website kann
das nicht sicher oder in ihrem Namen erledigen.

## Struktur

```
index.html          Einstiegsseite: lädt styles.css, die Runtime und app.js
app.js              App-Logik (React, als React.createElement(...) übersetzt) – wird ausgeführt
src/App.jsx         Dieselbe App-Logik als lesbares JSX (wird nicht direkt geladen)
data/recipes.json   517 Suchdatensätze, Themen und Zutaten-Chips – hier Einträge bearbeiten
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
enthält 517 Einträge: 487 Rezepte, 16 Sammlungen und 14 Referenzdokumente. Insgesamt 250
Rezeptdatensätze tragen den vorsichtig geprüften Ernährungs-Tag `vegetarisch`; davon stammen
11 aus den zusätzlich indexierten Originalen. Die Prüfung basiert auf den vorhandenen
PDF-Zutaten; sie kann nicht ausgewiesene Produktbestandteile nicht berücksichtigen und ist
keine Garantie für spezielle Ernährungsanforderungen.

Die Zutaten-Chips wurden um 28 häufige Begriffe erweitert; die Kategorie „Backen & Vorrat“
enthält passende zusätzliche Chips. Die Anwendung sucht weiterhin mit derselben Logik in
Titeln und `keywords`. Die Regeln und Prüfpunkte für künftig erstellte Rezept-PDFs stehen in
[docs/pdf-formatierungsregeln.md](docs/pdf-formatierungsregeln.md).

## Sortierung, Typ-Filter und Duplikate

- **Sortierung** (Auswahl „Sortierung“ über der Ergebnisliste):
  - `Rezeptnummer` (Standard): nach `code` aufsteigend, also `01-001`, `01-002`, … `13-030`.
    Dadurch erscheinen auch die später ergänzten Einträge an ihrer richtigen Stelle.
  - `Titel A–Z`: alphabetisch nach Titel (deutsch, Gross-/Kleinschreibung egal).
  - `Thema`: nach Thema, innerhalb eines Themas nach Rezeptnummer.
  - `Bewertung`: zuerst 👍 (Like), dann Einträge ohne Bewertung, zuletzt 👎 (Dislike);
    innerhalb einer Gruppe nach Rezeptnummer. Ohne Bewertungen entspricht das der Rezeptnummer.
- **Typ-Filter** („Typ“: Alle / Rezepte / Sammlungen / Referenzen): Der Typ stammt aus dem Feld
  `documentType` in `data/recipes.json`. Fehlt das Feld (die ursprünglichen 420 Rezepte),
  gilt der Eintrag als `recipe`. Insgesamt: 487 Rezepte (`recipe` oder ohne Feld),
  16 Sammlungen (`collection`), 14 Referenzen (`reference`) = 517. Die Zahlen in der Auswahl
  berücksichtigen die aktuelle Suche, das Thema, die Zutaten-Chips und die Duplikat-Einstellung.
- **Duplikate**: Einträge mit dem Feld `duplicateOf` (aktuell nur `13-030` „Pilzrezepte (Kopie 2)“,
  Duplikat von `13-025`) sind standardmässig ausgeblendet. Mit der Checkbox „Duplikate anzeigen“
  über der Ergebnisliste werden sie eingeblendet. Standardmässig zeigt die Seite daher
  516 Treffer (Sammlungen: 15).

## Handy-Ansicht (bis 640 px Breite)

Suche, Thema, Typ und Sortierung stehen oben. Die Zutaten-Chips („Häufige Zutaten“) sind
eingeklappt und lassen sich über einen Knopf ein- und ausblenden; der Knopf zeigt die Anzahl
ausgewählter Chips. In der Ergebnisliste entfällt die Spalte „Thema“, das Thema steht klein
unter der Rezeptnummer. Die Bewertungs-Buttons sind mindestens 40 × 40 px gross.

## Favicon

`index.html` verweist auf verkleinerte Versionen von `data/Rezepte-Wiki.ico` (Original,
unverändert): `data/favicon.ico` (16/32/48 px), `data/icon-192.png` (192 × 192 px) und
`data/apple-touch-icon.png` (180 × 180 px, Symbol auf dem iPad-/iPhone-Home-Bildschirm).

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
