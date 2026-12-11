# Recipe intake handoff: history and next steps

Updated: 2026-12-11

Use this document to continue the recipe-photo intake work in a new VS Code session. The
automatic import now uses the local OneDrive sync folder; the remaining work is setup and a
real end-to-end test on Mum's Windows laptop.

## Goal

From the live recipe site on Mum's Windows laptop, one button starts a terminal workflow. All
supported photos in the configured input folder at the time of the batch snapshot become one
recipe. The workflow OCRs the photos, creates one structured PDF directly in the OneDrive sync
folder, waits for Graph to report its private `webUrl`, adds the recipe's
code/title/theme/tags/PDF URL to `data/recipes.json`, pushes that index change directly to
`main`, and deletes the snapshotted photos only after sync and publication succeed.

The public recipe site stores recipe metadata and the private PDF URL. PDF access still
requires OneDrive permission. Supabase remains ratings-only and is not modified.

## Work history

1. The repository originally had a local, human-reviewed photo intake workflow but not a
   complete automated publisher.
2. The earlier workflow was tested with two magazine-page photos. The second page's two-column
   OCR was unreliable and was manually corrected for a local PDF. That test PDF was not
   indexed. Its input photo may still be in `data/intake/incoming`; inspect the configured
   input folder before the first live batch so it is not accidentally included.
3. The user chose a one-photo-or-many-photos batch model, a Windows custom URI handler launched
   from the static site, automatic OCR publishing without manual review, direct push to `main`,
   private OneDrive PDFs, and no Supabase recipe writes.
4. The batch flow, private URL handling, Git safeguards, Windows setup/launcher scripts,
   site button, documentation, and focused tests were implemented and pushed to `main`.

## Implemented

- The site button in `src/App.jsx` and generated `app.js` opens `rezepte-intake://process`.
  iPad/iPhone and non-Windows users get a laptop-only message.
- `Install-RecipeIntakeProtocol.ps1` registers the per-user Windows handler.
  `Configure-RecipeIntake.ps1` saves local settings under `%APPDATA%\Rezepte`.
  `Process-RecipeIntake.ps1` opens the visible terminal and runs the processor.
- `batch.mjs` snapshots photos present at trigger time, sorts by file modification time and
  filename, uses the first photo as the cover, and appends the remaining originals as PDF
  pages. Limit: 15 MB per photo, 20 photos and 100 MB total.
- OCR output is automatically structured and marked not manually verified. Clear themes are
  inferred; unclear themes use `00 · TBD – call your son`.
- The automatic batch writes PDFs to the OneDrive sync folder and reads `webUrl` via the official
  Microsoft Graph PowerShell authentication module. It does not upload the PDF through Graph,
  require a user-created Azure app, or create an anonymous sharing link.
- Git publication requires a clean working tree on `main`, stages only `data/recipes.json`,
  includes the required co-author trailer, and pushes to `origin main`.
- Batch state, locking, exact-file checks, and resumable publication/cleanup avoid duplicate
  recipe creation and preserve inputs on pre-publication errors.
- Changes to the local review workflow also preserve support for private OneDrive URLs.

## Validation already completed

- `node --test tools/recipe-intake/*.test.mjs`: 23 tests passed on this Windows PC with the
  installed Tesseract German/English data and Playwright Chromium.
- The new OneDrive Graph PowerShell module imports successfully; the expected device-code and
  Graph request cmdlets are available.
- The PowerShell setup/processing scripts parse successfully, and `git diff --check` passes.
- A real Microsoft sign-in, cloud sync confirmation, live GitHub publish, and fresh-photo
  end-to-end run are still pending. The OneDrive `Incoming` folder was empty at last check.

## Next steps on Mum's Windows laptop

1. Pull the latest `main` into the repository clone that will handle photo intake. Check that
   it is on `main` with a clean working tree.
2. Install Node.js 20+, Git, and Tesseract with German and English language data (`deu`, `eng`).
   In the repository run `npm install` and `node .\node_modules\playwright\cli.js install chromium`.
3. Ensure Git commit identity is configured (`user.name`, `user.email`) and Git credentials can
   push to `origin/main`.
4. Run `powershell -ExecutionPolicy Bypass -File .\tools\recipe-intake\Configure-RecipeIntake.ps1 -UseDefaults`
   for the standard OneDrive-synced input/output locations, or choose folders inside the OneDrive
   sync root interactively. The script installs only `Microsoft.Graph.Authentication` if missing.
5. Run `powershell -ExecutionPolicy Bypass -File .\tools\recipe-intake\Install-RecipeIntakeProtocol.ps1`.
   This is per Windows user and does not require administrator access.
6. Inspect the configured input folder and remove/move any old test photo that should not be
   included. Place one fresh test photo there and click **Neues Rezept aus Fotos erstellen**
   from the live site on that Windows laptop.
7. On the first run, complete Microsoft sign-in and approve the official Graph client's
   `Files.Read` access. Verify that OneDrive sync is detected, the PDF is in the synced output
   folder, the index is pushed and appears on the live site, and only the snapshotted input photo
   is deleted.
8. Repeat with two or three photos to verify they become one recipe and the original images
   appear as separate pages in its PDF.

Full setup instructions are in [recipe-intake.md](./recipe-intake.md). The processor and
Windows scripts are in `tools/recipe-intake/`.

## Known limitations and cautions

- OCR is intentionally automatic and unreviewed. Two-column, blurry, rotated, or low-contrast
  photos can produce incorrect titles, quantities, ingredients, or instructions. Check the
  resulting PDF during the Windows test; source status is marked as not verified.
- The Graph PowerShell authentication context is stored for the current Windows user; Microsoft
  may request sign-in again if consent or the token cache expires.
- A private PDF URL does not grant access by itself. Intended readers must already have
  permission to the OneDrive file/folder.
- A failed Git push leaves the batch state and photos for retry. The local `main` branch must
  be reconciled manually if it is behind or conflicts with `origin/main`.
- The Windows scripts could not be executed or syntax-validated on the macOS development
  machine. Treat the first run on Mum's laptop as an installation test, not yet as production
  readiness.
