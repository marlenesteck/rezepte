# Local recipe photo intake

The local intake tool watches an input folder, runs OCR with Tesseract, and creates a reviewed
recipe PDF with a headless Chromium renderer. OCR is a draft only. The operator must compare
the title, ingredients, quantities, steps, photo and source status with the original before
the PDF is indexed. The tool does not invent missing recipe or source information.

## Requirements

- Node.js 20 or newer
- Tesseract OCR with German and English language data (`deu` and `eng`)
- Playwright's Chromium browser (`npx playwright install chromium`)
- A Microsoft Graph app registration to upload PDFs and create OneDrive links (optional)

## Run locally

1. Install dependencies with `npm install`.
2. Install the PDF browser with `npx playwright install chromium`.
3. Start the local importer with `npm run recipe:intake`.
4. Open `http://127.0.0.1:4173`.
5. Add JPG, PNG or WEBP photos to `data/intake/incoming`.

The default PDF output is `data/intake/output`. Set `REZEPTE_INBOX` to the OneDrive-synced
input folder if it is elsewhere. `REZEPTE_INDEX` may point to a different recipe index. All
paths may be absolute; use the normal environment-variable syntax for the operating system.
`REZEPTE_OCR_LANG` defaults to `deu+eng`; select only language packs installed with Tesseract.

The importer binds only to loopback. Photos, OCR text, job records, backups and generated PDFs
are local and ignored by Git. Tesseract is launched without a shell. Only JPG, PNG and WEBP
are accepted, with a 15 MB per-image limit.

## Review and publish

Choose a queued photo, review the OCR, enter the structured ingredients and steps, and select
the appropriate source status. The featured dish photo must be explicitly confirmed, chosen
separately, or consciously marked unavailable.

For common printed layouts without explicit ingredient or method headings, the importer also
uses a serving header and numbered steps as extraction cues. These are still OCR suggestions;
review and correct every field against the photo before generating or indexing a PDF.
Swiss headings such as “Das brauchts” and “Und so wirds gemacht” are recognized, but text from
two-column pages can still be interleaved by OCR and must be checked and corrected manually.

The default flow writes a PDF locally, then waits for a verified HTTPS OneDrive sharing URL
before adding the recipe to `data/recipes.json`. Alternatively, configure Microsoft Graph to
upload the PDF and create the link automatically:

- Register a public-client app in Microsoft Entra for personal Microsoft accounts, enable
  device-code sign-in, and grant delegated `Files.ReadWrite` and `User.Read` permissions.
- Set `REZEPTE_GRAPH_CLIENT_ID` to its application (client) ID.
- Set `REZEPTE_ONEDRIVE_FOLDER` to an existing folder path in OneDrive (or leave it empty for
  the drive root).
- Set `REZEPTE_ONEDRIVE_LINK_SCOPE` explicitly to `anonymous` or `organization`.

The tool uses Microsoft device-code sign-in and keeps the access token in memory only.
`anonymous` creates a link that anyone who receives it can use; PDFs linked this way are
effectively public. `organization` restricts access to the tenant and may not work for public
site visitors. The tool will not choose a sharing scope on its own.

On Windows, run `tools\recipe-intake\Start-RecipeIntake.cmd` from the repository after
installing dependencies and Chromium. Set the Graph and path environment variables in the
same PowerShell session first. For GitHub PR creation, authenticate `gh` as the repository
owner and set `REZEPTE_GITHUB_PUBLISH=1`; the importer refuses to publish from a dirty working
tree or from a branch other than the configured base branch.

The index update is backed up and uses the existing `code`, `theme`, `keywords` and
`documentType` fields plus `pdfUrl`. Optional GitHub PR publication is described below.

The published page supports direct HTTPS `pdfUrl` values and retains its existing `onedriveId`
links. User ratings remain in Supabase and are keyed by user ID and recipe code; they are not
rewritten by this tool. To let the importer create a branch, commit the index, push it and open
a PR with GitHub CLI, set `REZEPTE_GITHUB_PUBLISH=1`. The checkout must be clean and on the
base branch (default `main`), and `gh` must already be authenticated. The PR is not merged
automatically. Without this setting, the index is updated locally for normal review and
publication.

## Tests

Run `npm test` for the recipe validation and formatting tests. The browser-based PDF path also
requires the Playwright Chromium installation.
