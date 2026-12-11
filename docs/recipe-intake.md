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
- Tesseract OCR with German and English data (`deu` and `eng`).
- Project dependencies and Playwright Chromium (`npm install` and
  `node .\node_modules\playwright\cli.js install chromium`).
- A Microsoft Entra public-client app that allows personal Microsoft accounts and public
  client/device-code flows, with delegated `Files.ReadWrite` and `User.Read` permissions.

### One-time setup on Mum's laptop

1. Update the repository clone to the latest `main` and verify `git status` is clean.
2. Run `powershell -ExecutionPolicy Bypass -File .\tools\recipe-intake\Configure-RecipeIntake.ps1`.
   Enter the Microsoft app client ID, an existing destination folder path as it appears in
   OneDrive, the local/OneDrive-synced input folder, the local PDF output folder, and the
   Tesseract command or full path.
   Configuration is stored under `%APPDATA%\Rezepte`; it is not committed to Git.
3. Run `powershell -ExecutionPolicy Bypass -File .\tools\recipe-intake\Install-RecipeIntakeProtocol.ps1`
   once. It registers the per-user `rezepte-intake://` handler; no administrator access is
   required.
4. Confirm Windows Git authentication works by running `git push origin main` from the
   repository. The batch flow commits and pushes only `data/recipes.json` directly to `main`.
5. Open the live recipe page in a Windows browser. Add one or more JPG, PNG, or WEBP photos to
   the configured input folder, then click **Neues Rezept aus Fotos erstellen**.

Windows may ask permission to open the external application. A PowerShell terminal then shows
the device-code sign-in instructions and processing progress. Complete Microsoft sign-in when
prompted; the access token is kept in memory only, so sign-in may be requested for each run.
The PDF is written to the configured output folder and uploaded to the configured
private OneDrive folder. Its private HTTPS URL and recipe title/tags are added to
`data/recipes.json`, then the index commit is pushed to `main`. The static site updates after
the GitHub Pages deployment finishes. Supabase is not changed; it remains ratings-only.

The web page explains that processing must be started on Mum's Windows laptop when opened on
an iPad, iPhone, Mac, or another unsupported device. The protocol handler is local to the
Windows user account and repository clone.

### Batch behavior and safety

- One photo means one recipe; multiple photos present at the trigger are one recipe.
- Photos are ordered by file modification time, then filename. The first is the PDF cover;
  remaining original photos are appended as full-page source images.
- OCR is automatically structured without human review. Two-column and low-quality photos can
  produce incorrect titles, ingredients, or steps. PDFs are marked as not manually verified.
- Clear theme keywords select a theme; uncertain themes use `00 · TBD – call your son`.
- Inputs are deleted only after the private PDF upload and GitHub push both succeed, and only
  if each input still matches the exact snapshotted file. Pre-publish errors leave inputs
  untouched; a post-publish cleanup problem can be retried from the saved batch state.
- Photos added after a batch snapshot are not deleted or included in that batch.
- A retry resumes an interrupted batch rather than creating a duplicate recipe. If a Git push
  fails, fix the Git/network issue and click again.
- The flow requires a clean working tree on `main`; unrelated or staged changes block the
  automatic commit. Only `data/recipes.json` is staged and committed.
- PDFs are uploaded as private OneDrive files; no anonymous sharing link is created. Visitors
  need OneDrive access to open the PDF.
- Each input is limited to 15 MB, with at most 20 photos and 100 MB total per batch.

The generated PDF remains in the configured local output folder as well as being uploaded to
OneDrive. Set that output folder to a OneDrive-synced location if a local synchronized copy is
also wanted. The input folder can likewise be the OneDrive-synced folder used by Mum's phone.

## Local review workflow

1. Install dependencies with `npm install`.
2. Install the PDF browser with `node .\node_modules\playwright\cli.js install chromium`.
3. Start the local importer with `npm run recipe:intake` or run
   `tools\recipe-intake\Start-RecipeIntake.cmd` on Windows.
4. Open `http://127.0.0.1:4173` and add a supported photo to `data/intake/incoming`.
5. Review and correct the OCR, confirm the source status and featured photo, then generate the
   PDF and publish its index entry.

This review UI binds only to loopback. Photos, OCR text, job records, backups and generated
PDFs are local and ignored by Git. Tesseract is launched without a shell.

For common printed layouts without explicit ingredient or method headings, the importer also
uses a serving header and numbered steps as extraction cues. Swiss headings such as “Das
brauchts” and “Und so wirds gemacht” are recognized, but text from two-column pages can still
be interleaved by OCR and should be corrected during review.

For optional OneDrive upload in the review workflow, set `REZEPTE_GRAPH_CLIENT_ID`,
`REZEPTE_ONEDRIVE_FOLDER`, and `REZEPTE_ONEDRIVE_LINK_SCOPE` explicitly to `private`,
`anonymous`, or `organization`. The default automatic workflow requires `private`; anonymous
links are effectively public and are not used by it. The device-code flow keeps access tokens
in memory only.

The review workflow can optionally create a GitHub pull request when
`REZEPTE_GITHUB_PUBLISH=1` and `gh` is authenticated. Automatic batch processing is separate
and pushes directly to `main` as described above.

## Tests

Run `npm test` for intake, PDF, private OneDrive URL, batch retry, Git publication, and recipe
formatting tests. PDF tests require the Playwright Chromium installation.
