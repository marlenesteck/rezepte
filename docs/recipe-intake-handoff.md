# Recipe intake handoff: history and next steps

Updated: 2026-12-11

Use this document to continue the recipe-photo intake work in a new VS Code session. The
`06-023` batch has been published from this Windows laptop. A separate fresh-photo smoke test
and validation of the browser-to-terminal launch remain.

## Goal

From the live recipe site on Mum's Windows laptop, one button starts a terminal workflow. All
supported photos in the configured input folder at the time of the batch snapshot become one
recipe. The workflow OCRs the photos, creates one structured PDF directly in the OneDrive sync
folder, asks for the private OneDrive file URL after sync, adds the recipe's
code/title/theme/tags/PDF URL to `data/recipes.json`, pushes that index change directly to
`main`, and deletes the snapshotted photos only after the URL is supplied and publication succeeds.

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
- The automatic batch writes PDFs to the OneDrive sync folder and prompts for the private file
  URL after sync. It does not use Microsoft Graph, require an Azure app, upload the PDF, or create
  a sharing link.
- Git publication requires a clean working tree on `main`, stages only `data/recipes.json`,
  includes the required co-author trailer, and pushes to `origin main`.
- Batch state, locking, exact-file checks, and resumable publication/cleanup avoid duplicate
  recipe creation and preserve inputs on pre-publication errors.
- Changes to the local review workflow also preserve support for private OneDrive URLs.

## Validation already completed

- The new manual OneDrive URL prompt validates HTTPS OneDrive/SharePoint hosts and the configured
  sync-folder path.
- The latest focused batch tests pass (2 passed), including a regression check that index updates
  preserve the existing compact recipe-entry format.
- An earlier full `npm.cmd test` run passed 22 tests and skipped 1 because Tesseract was not
  installed.
- Microsoft Graph device-code authentication repeatedly exceeded its 120-second timeout, and
  WAM authentication failed because the terminal process had no window handle. The workflow now
  avoids both authentication paths and asks for the private OneDrive file URL after sync.
- Batch `06-023` was published by commit `068a64d1`; formatting cleanup was pushed in `68da814`.
  The live site shows its OneDrive link. The photo was removed after the successful push.

## Current batch

- Batch `06-023` (`Lachs mit Birnen und Meerrettich`) is complete and its entry is in
  `data/recipes.json`. The private OneDrive browser URL was copied from the file opened in the
  folder listing; OneDrive search did not return it.
- The folder listing showed `06-020` followed by `06-023`. The index already contains `06-021`
  (`Olivenöl-Tomaten-Jus mit Crevetten`) and `06-022` (`Seeteufel Elmar`), so `06-023` is the
  correct next recipe code. Do not renumber it.
- The batch photo was deleted after the GitHub push. Do not resume this completed batch.

## Next steps

1. When a different recipe photo is ready, run a fresh-photo end-to-end smoke test. Confirm the
   generated PDF, private OneDrive URL, GitHub push, live site entry, and post-push photo cleanup.
2. Separately validate that clicking **Neues Rezept aus Fotos erstellen** from the live site opens
   the visible terminal prompt correctly; the earlier VS Code browser attempt did not reliably do so.

Full setup instructions are in [recipe-intake.md](./recipe-intake.md). The processor and
Windows scripts are in `tools/recipe-intake/`.

## Known limitations and cautions

- OCR is intentionally automatic and unreviewed. Two-column, blurry, rotated, or low-contrast
  photos can produce incorrect titles, quantities, ingredients, or instructions. Check the
  resulting PDF during the Windows test; source status is marked as not verified.
- The terminal pauses for the OneDrive file URL; do not use a generated sharing link. Readers
  need existing OneDrive permission to open the private PDF.
- A private PDF URL does not grant access by itself. Intended readers must already have
  permission to the OneDrive file/folder.
- A failed Git push leaves the batch state and photos for retry. The local `main` branch must
  be reconciled manually if it is behind or conflicts with `origin/main`.
- The recipe is marked as partially verified: only its title was confirmed from the photo;
  ingredients and instructions were omitted because OCR was unreliable.
