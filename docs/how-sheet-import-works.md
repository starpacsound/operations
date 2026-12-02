# How Import from Google Sheet works (and how to rebuild it)

**What it is:** two buttons in the Asset Catalogue, "Detailed from Sheet" and "General from Sheet". Each reads a Google Sheet made from the v6 import template, checks it with the same rules as the CSV importer, adds the good rows, then moves those rows from the **Assets** tab to the **Imported** tab. Problem rows stay on Assets with the reason shown on the check screen.

| What | Where |
| --- | --- |
| The two Sheets | Your Google Drive (any owner), shared (Editor) with the Google account that owns the import script |
| Script address and the two Sheet links | `settings/app` (`sheetImportUrl`, `sheetImportDetailed`, `sheetImportGeneral`), saved once by an Admin in the app |
| The script | `apps-script/sheet-import/Code.gs` (Web app, Execute as Me, Anyone) |

**The script checks on every call:** the person's sign-in token (using the script-only API key; the website key is referrer-restricted and gets a 403), that the account is approved, and that they are an Admin or a Co-Admin with import and add rights.

**No duplicates:** ids are made from the row contents, exactly like the CSV importer, so adding the same row twice overwrites instead of duplicating. Detailed rows with the same Brand + Model + Serial are skipped. Rows are moved only after the app has saved them and the script confirms the row is unchanged.

**Costs:** one Firestore write per added asset (plus a log entry); reads are the normal list. The free daily write limit applies, so very large imports can be split over two days.

**If something is lost:** make a new script project, paste `Code.gs` and `appsscript.json`, paste the script-only key on the FIREBASE_API_KEY line, deploy as a Web app, then paste the new address in the app. The Sheets and the assets are untouched.
