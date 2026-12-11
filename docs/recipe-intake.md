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
- The OneDrive Desktop sync client signed into the Microsoft account that owns the recipe folder.
- PowerShell 7. Microsoft Graph authentication can fail with a listener error under Windows
  PowerShell 5.1; install the official Microsoft package with
  `winget install --id Microsoft.PowerShell --exact`.
- The official `Microsoft.Graph.Authentication` PowerShell module. The setup script installs
  this module for the current Windows user and records its manifest path so PowerShell 7 can
  import it even when the module was installed under the Windows PowerShell module directory;
  it does not install the full Graph SDK.

### One-time setup on Mum's laptop

1. Update the repository clone to the latest `main` and verify `git status` is clean.
2. Run `powershell -ExecutionPolicy Bypass -File .\tools\recipe-intake\Configure-RecipeIntake.ps1 -UseDefaults`
   for the standard OneDrive folders, or omit `-UseDefaults` to choose paths interactively.
   The defaults use `Dokumente\05 Reisen, Camping & Freizeit\Rezepte, Weine & Restaurants\01 Rezepte\Incoming`
   for photos and the parent `01 Rezepte` folder for generated PDFs. Keep the PDF output inside
   the OneDrive sync root. Configuration is stored under `%APPDATA%\Rezepte`; it is not
   committed to Git.
3. Run `powershell -ExecutionPolicy Bypass -File .\tools\recipe-intake\Install-RecipeIntakeProtocol.ps1`
   once. It registers the per-user `rezepte-intake://` handler; no administrator access is
   required.
4. Confirm Windows Git authentication works by running `git push origin main` from the
   repository. The batch flow commits and pushes only `data/recipes.json` directly to `main`.
5. Open the live recipe page in a Windows browser. Add one or more JPG, PNG, or WEBP photos to
   the configured input folder, then click **Neues Rezept aus Fotos erstellen**.

Windows may ask permission to open the external application. On the first run, the official
Microsoft Graph PowerShell client requests `Files.Read` access to the signed-in OneDrive
account. Complete the Microsoft sign-in/consent shown in the terminal. The Graph module stores
its authentication context for the current Windows user; if Microsoft later requires it, sign
in again.

The PDF is created directly in the configured OneDrive-synced output folder. The batch makes
no Graph upload and creates no sharing link: it polls Microsoft Graph until OneDrive reports
the synced file and its private HTTPS `webUrl`. The recipe title/tags and URL are then added
to `data/recipes.json`, and the index commit is pushed to `main`. Input photos are removed
only after sync is confirmed and the GitHub push succeeds. The static site updates after the
GitHub Pages deployment finishes. Supabase is not changed; it remains ratings-only.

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
- Inputs are deleted only after OneDrive confirms the PDF and the GitHub push succeeds, and only
  if each input still matches the exact snapshotted file. Pre-publish errors leave inputs
  untouched; a post-publish cleanup problem can be retried from the saved batch state.
- Photos added after a batch snapshot are not deleted or included in that batch.
- A retry resumes an interrupted batch rather than creating a duplicate recipe. If a Git push
  fails, fix the Git/network issue and click again.
- The flow requires a clean working tree on `main`; unrelated or staged changes block the
  automatic commit. Only `data/recipes.json` is staged and committed.
- PDFs are created in the OneDrive sync folder and are not given anonymous sharing links.
  Visitors need OneDrive access to open the PDF.
- Each input is limited to 15 MB, with at most 20 photos and 100 MB total per batch.

The generated PDF remains in the configured OneDrive-synced output folder. The input folder
can likewise be the OneDrive-synced folder used by Mum's phone.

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

The local review workflow's optional direct upload remains separate and can still be configured
with `REZEPTE_GRAPH_CLIENT_ID`, `REZEPTE_ONEDRIVE_FOLDER`, and
`REZEPTE_ONEDRIVE_LINK_SCOPE`. These settings are not required by the automatic OneDrive-sync
workflow.

The review workflow can optionally create a GitHub pull request when
`REZEPTE_GITHUB_PUBLISH=1` and `gh` is authenticated. Automatic batch processing is separate
and pushes directly to `main` as described above.

## Tests

Run `npm test` for intake, PDF, private OneDrive URL, batch retry, Git publication, and recipe
formatting tests. PDF tests require the Playwright Chromium installation.
