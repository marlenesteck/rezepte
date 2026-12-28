# Recipe intake handoff: history and next steps

Updated: 2026-12-28

Use this document to continue the recipe-photo intake work. Develop on Mac; smoke-test on Mum’s
Windows laptop. Supabase remains ratings-only.

## Goal

From the live recipe site on Mum's Windows laptop, one button starts a **German** terminal
workflow. Photos in the configured input folder become one recipe. OCR uses PaddleOCR (Windows
OCR then Tesseract as fallback), builds a structured PDF in the OneDrive sync folder, resolves
the private file URL via Microsoft Graph (refresh token from one-time Configure login), updates
`data/recipes.json`, pushes `main`, and deletes the snapshotted photos after success. Empty
inbox opens Explorer and waits for Enter.

## Implemented (current)

- Site button → `rezepte-intake://process` (Windows only).
- `Setup-RecipeIntake.ps1` one-shot; `Configure-RecipeIntake.ps1` + Graph device login storing
  `%APPDATA%\Rezepte\graph-token.json`; protocol install uses System32 `powershell.exe`.
- `gemini.mjs`: optional first reader (free Gemini API key via `REZEPTE_GEMINI_API_KEY`); returns
  a structured recipe that `batch.mjs` uses directly. Any failure falls back to the local OCR.
- `ocr.mjs`: PaddleOCR (`ppu-paddle-ocr`, v6 small) fused with Apple Vision on Mac or
  Windows.Media.Ocr on Windows, then Tesseract. Windows OCR re-reads up to eight
  doubtful lines from a larger crop and returns those readings as alternates.
  HEIC/HEIF converted locally. The fusion keeps fractions (`1½`, `¼`, `½`) and `dl`
  without a paid API.
- `OneDriveSyncUrlResolver` polls Graph for the synced PDF `webUrl` (no paste). Optional
  `REZEPTE_ALLOW_URL_PASTE=1` emergency fallback.
- Score-based `inferTheme` (title-weighted Apéro vs Fisch); theme `0` = `Unklar – bitte prüfen`.
- German progress/errors in `batch.mjs` and `Process-RecipeIntake.ps1`.
- The recipe window opens in the classic Windows Console Host (`conhost.exe`), never in
  Windows Terminal: a Windows 11 26H2 Windows Terminal input bug can leave the mouse
  captured and block clicks on every window until Ctrl+Alt+Del. The protocol handler starts
  `conhost.exe`; an older registration is moved there by a one-time self-relaunch. Quick
  edit and mouse input stay off for the window's whole lifetime.
- Empty-inbox waiting reads Enter from Node's real console stdin. Do not pipe `$null` into
  Node: a closed stdin makes the prompt fail with "unsettled top-level await".

## Prior validation

- Batch `06-023` was published earlier with the old Tesseract + URL-paste path.
- Browser→terminal launch on the real laptop still needs a fresh confirmation after this upgrade.

## Next steps on Mum’s PC

1. `git pull` on `main`, then
   `Setup-RecipeIntake.ps1 -UseDefaults -GraphClientId "<id>"` (or Configure + Install).
2. Fresh-photo smoke test via the live button (PDF, auto URL, push, live site, cleanup).
3. Empty-inbox Explorer + Enter path.
4. Spot-check theme: snack Brioche+Lachsrogen → 01; fish main → 06.

## Known limitations

- OCR is unreviewed; hard layouts can still misread. Batches with no title and no ingredients abort.
- Graph token can expire or be revoked—re-run Configure login.
- Private `webUrl` does not grant access; readers need existing OneDrive permission.
- Failed Git push leaves batch state for retry; reconcile `main` manually if behind remote.
