# Subtitle appraiser

Works out what subtitle translations cost, priced by character count. Drop archives (`.zip`, `.rar`, `.7z`, `.tar`, `.gz`), folders or subtitle files (`.srt`, `.vtt`, `.ass`/`.ssa`, MicroDVD `.sub`). You get a per-translator report and can download it as XLSX, CSV or TSV.

Everything runs in the browser. Files are never uploaded.

**Live:** https://mitio.github.io/subtitles-appraiser/

## How it counts

- Every character of each subtitle's text counts, spaces included. Cue numbers and timecodes don't. The lines of a cue are joined with no separator.
- Price per file = characters × price ÷ characters-per-unit (default 0.28 per 72 characters), rounded to 2 decimals. Totals are the sum of the files.
- Formatting tags (`<i>`, `<font …>`, `{\an8}`) are left out by default. Untick "Ignore formatting tags" to count them, as the old `count-subs.php` did.
- With tags counted, `.srt` results match `count-subs.php` exactly.
- The encoding is detected per file: UTF-8/16 with or without BOM, CP1251, KOI8-R, ISO-8859-5 or CP866.
- Each translator is the first folder or archive below whatever all the dropped files share. Example: dropping `Ivan.rar` and `Maria.rar` gives two translators, and so does `all.zip` containing `Ivan/` and `Maria/`.
- Flagged for review:
  - files with identical content (only the first is included)
  - repeated film numbers
  - names with no film number
  - low-confidence encodings
  - unusually long subtitles
  - files the old script would have counted differently
- Untick a row to leave it out of the totals and the downloads.

You can preset the settings in the URL: `?price=0.28&unit=72&markup=count&lang=en`.

## Development

No build step. Serve the folder (`npm start`, then open http://localhost:8000) and run the tests with `npm test` (Node 20+).

Vendored libraries: [libarchive.js](https://github.com/nika-begiashvili/libarchivejs) 2.0.2 (MIT) handles archives and [SheetJS](https://sheetjs.com) 0.20.3 (Apache-2.0) writes XLSX.
