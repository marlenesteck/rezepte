# Recipe photo intake

The intake tool supports two workflows:

- **Automatic batch processing:** click the recipe-site button on Mum's configured Windows
  laptop. All supported photos in the input folder at that moment become one recipe.
- **Local review workflow:** run the intake server and inspect/correct OCR before generating a
  PDF. This remains available for recipes that need human correction.

## Automatic Windows workflow

### Requirements

- Node.js 20 or newer, Git, and an up-to-date clone of this repository on branch `main`.
- A clean Git working tree and Git authentication that can push to `origin/main`.
- Project dependencies including PaddleOCR (`npm install`) and Playwright Chromium
  (`node .\node_modules\playwright\cli.js install chromium`).
- Internet access on the first OCR run to download PaddleOCR's recognition, layout and
  orientation models (about 170 MB); subsequent runs use the local model cache.
- The OneDrive Desktop sync client signed into the Microsoft account that owns the recipe folder.
- A Microsoft Graph **public client** app registration (personal Microsoft accounts) whose
  Client ID is entered during Configure. Scopes used: `Files.ReadWrite`, `User.Read`,
  `offline_access`. The refresh token is stored only under `%APPDATA%\Rezepte\` (never in Git).
- Optional but strongly recommended: a **free Gemini API key** (no payment details; create it at
  https://aistudio.google.com/apikey with any Google account and enter it in Configure, or set
  `REZEPTE_GEMINI_API_KEY`). Gemini reads the photo like a person would and returns title,
  servings, ingredients and steps directly. It runs in Google's cloud, so it adds no load to the
  laptop. The photo is sent to Google, and on the free tier Google may use it to improve its
  products. The free tier is rate-limited (a few recipes at a time is fine).
  `REZEPTE_GEMINI_MODEL` (comma-separated) overrides the default model order
  (`gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.5-flash`, `gemini-flash-latest`, then the
  weaker lite models). On the four test photos the first three read every word correctly in
  8–26 seconds; the lite models dropped or garbled sentences. If a model is overloaded or its
  free quota is used up, the next one is tried automatically.
- Local fallback, used automatically without a key, without internet or when Gemini fails:
  PaddleOCR combined with the free on-device reader (Apple Vision on a Mac, Windows OCR on
  Mum's laptop) so fractions and units survive, then Tesseract (optional, last resort). Windows
  re-reads a few doubtful lines at a larger size. Local OCR is not flawless on small or
  low-contrast print, so check the PDF.

### One-time setup on Mum's laptop

Preferred one-shot:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\recipe-intake\Setup-RecipeIntake.ps1 -UseDefaults -GraphClientId "<your-app-client-id>"
```

Or step by step:

1. Update the repository clone to the latest `main` and verify `git status` is clean.
2. Run `npm install` and install Playwright Chromium (Setup does this automatically).
3. Run `Install-RecipeIntakeProtocol.ps1` once (registers `rezepte-intake://` and opens the
   recipe window in the classic Windows Console Host). Re-run it after this update so the
   window opens there directly without a brief Windows Terminal window first.
4. Run `Configure-RecipeIntake.ps1` (with `-UseDefaults` for the standard OneDrive folders).
   Enter the Graph Client ID and complete the **one-time Microsoft device login** in the browser.
   Settings and `graph-token.json` live under `%APPDATA%\Rezepte` and are not committed.
5. Confirm `git push origin main` works from the repository.
6. Open the live recipe page in a Windows browser. Add photos to the Incoming folder (JPG, PNG,
   WEBP, HEIC, HEIF), then click **Neues Rezept aus Fotos erstellen**.

Windows may ask permission to open the external application. The terminal speaks **German**,
runs OCR (PaddleOCR together with Windows OCR, then Tesseract if both fail), writes the PDF into the OneDrive sync
folder, waits until Graph can see the synced file, stores the private `webUrl`, updates
`data/recipes.json`, and pushes `main`. No URL paste in the happy path.

The window opens in the classic Windows Console Host (`conhost.exe`), not in Windows Terminal.
On Windows 11 26H2 a Windows Terminal input bug can leave the mouse captured after a click,
so clicks no longer reach any window on the desktop until Ctrl+Alt+Del is pressed. The
protocol handler starts the window through `conhost.exe`; if an older registration still starts
Windows Terminal, the launcher relaunches itself in `conhost.exe` once at startup and the
Terminal window closes again. Quick edit and mouse input are switched off for the whole
lifetime of the window, so a click cannot start a text selection that pauses the script.

The window is maximized on startup. If it stays small, press Windows+Up to maximize it
manually. It uses coloured headings and numbered steps and stays open until Enter is pressed.
Messages remain readable without colour.

If the inbox is empty, the tool asks Explorer to open that folder visibly (the terminal stays
usable); place photos, press Enter in the terminal, and processing continues. If Explorer
cannot be opened or is not visible, press Windows+E and open the folder path printed in the
terminal.

Supabase is not changed; it remains ratings-only. New recipes appear from `data/recipes.json`
after GitHub Pages refreshes.

Emergency only: set `REZEPTE_ALLOW_URL_PASTE=1` in the settings file to fall back to a manual
OneDrive URL prompt if Graph lookup fails.

### Mum smoke-test checklist

1. Run Setup / Configure so Graph login succeeded (`%APPDATA%\Rezepte\graph-token.json` exists).
2. Put 1–2 clear recipe photos in Incoming; click the live-site button; confirm the German
   terminal opens.
3. Confirm PDF appears in the OneDrive recipe folder and the live site shows the new code/title
   with a working PDF link after Pages deploys.
4. Empty-inbox check: with another Explorer window already open, leave Incoming empty and click
   again. Confirm Explorer visibly displays Incoming, add a photo, and press Enter in the terminal.
5. Optional: confirm an Apéro snack (Brioche + Lachsrogen) vs a fish main (Lachsfilet) lands in
   themes 1 vs 6.

### Batch behavior and safety

- One photo means one recipe; multiple photos present at the trigger are one recipe.
- Photos are ordered by file modification time, then filename. The first is the PDF cover;
  remaining original photos are appended as full-page source images.
- OCR is automatic (no review UI). With a Gemini key the photo is read by Gemini; otherwise
  two-column and low-quality photos can still be wrong. PDFs are marked as not manually verified.
  Batches with neither title nor ingredients are refused. Spots Gemini was unsure about are
  printed in the terminal as «Bitte im PDF prüfen».
- The terminal reports the OCR engine and any failed fallback attempts. Tesseract requires both
  German and English language data for the default `deu+eng` setting.
- Theme inference is score-based (title weighs more). Uncertain themes use
  `00 · Unklar – bitte prüfen`.
- Keywords include title and extracted ingredient words so chip search works better.
- Inputs are deleted only after the Graph URL is resolved and the GitHub push succeeds, and only
  if each input still matches the snapshotted file.
- A retry resumes an interrupted batch rather than creating a duplicate recipe.
- Clean working tree on `main` required; only `data/recipes.json` is committed.
- Limits: 15 MB per photo, 20 photos, 100 MB total per batch.

## Local review workflow

1. Install dependencies with `npm install`.
2. Install the PDF browser with `node .\node_modules\playwright\cli.js install chromium`.
3. Start the local importer with `npm run recipe:intake` or run
   `tools\recipe-intake\Start-RecipeIntake.cmd` on Windows.
4. Open `http://127.0.0.1:4173` and add a supported photo to `data/intake/incoming`.
5. Review and correct the OCR, confirm the source status and featured photo, then generate the
   PDF and publish its index entry.

This review UI binds only to loopback. Photos, OCR text, job records, backups and generated
PDFs are local and ignored by Git. The shared OCR module prefers PaddleOCR (same as the batch).

The review workflow can still use Graph upload settings (`REZEPTE_GRAPH_CLIENT_ID`,
`REZEPTE_ONEDRIVE_FOLDER`, `REZEPTE_ONEDRIVE_LINK_SCOPE`) and may open a pull request when
`REZEPTE_GITHUB_PUBLISH=1` and `gh` is authenticated. Automatic batch processing pushes
directly to `main`.

## Mac development vs Windows E2E

- **Mac:** run `npm test` for unit coverage (theme scoring, Graph refresh mock, empty-inbox wait
  stubs, batch retry). Recipe photos can be read here: PaddleOCR plus Apple Vision. Protocol
  handler, real OneDrive sync, and Windows OCR are not exercised.
- **Mum’s Windows laptop:** run Setup once, then the smoke-test checklist above. No Cursor IDE
  required—git pull + PowerShell is enough.

## Tests

Run `npm test` for intake, PDF, Graph/OneDrive, batch retry, Git publication, and recipe
formatting tests. PDF tests require the Playwright Chromium installation.
