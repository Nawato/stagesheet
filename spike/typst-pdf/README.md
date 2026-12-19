# Issue #4 spike — vector PDF via typst: evidence

**Question:** can a Rust+typst pipeline render the setlist sheet as a
selectable-text A4 PDF that matches the sheet rules (SKILL.md "Sheet markup
and CSS" / "Export", `src/sheet.ts`, `src/exporter.ts`), well enough to
replace or complement the 300 dpi raster export?

**Verdict: it works, and the output is good. Recommendation: offer both**
(opt-in vector PDF, raster stays the default) — details and caveats below.
This spike is evidence only: standalone crate, no app code touched, no
`src/`/`src-tauri/` changes, not a workspace member (`[workspace]` in its
own `Cargo.toml` detaches it).

## Versions

- `typst = "=0.15.1"`, `typst-pdf = "=0.15.1"`, `typst-layout = "=0.15.1"`
  (layout is a separate crate in 0.15 and not re-exported by `typst`, so it
  must be a direct dependency to name `PagedDocument` for `typst::compile`).
- `image = 0.25.9` (same pin as `stagesheet-core`) for logo grayscaling.
- `Library::default()` needs `typst::LibraryExt` in scope (0.15 API).
- Built with the machine's rustc/cargo; `Cargo.lock` is committed alongside.

## How to run

```sh
cd spike/typst-pdf
cargo run --release        # writes out/short.pdf, out/long.pdf (+ the generated .typ)
pdfinfo out/long.pdf       # page size / count
pdftotext out/long.pdf -   #Selectable-text proof
```

Requires Liberation Sans/DejaVu Sans font files at the hardcoded system
paths in `load_fonts()` (`/usr/share/fonts/liberation|TTF`) — a spike-local
stand-in for font handling (see Risks).

## What was produced

Hardcoded samples mirroring sheet visibility for one combination —
**Key + Tuning + BPM + Duration on, Comment on** (`#`, `Song`, `Key`,
`Tuning`, `BPM`, `Duration`): preset `.cols-5-tuning` widths
6/50/9/10/9/16 (`info_widths` mirrors `sheetTableClass` + app.css for the
other combinations too, but only the all-four arm is exercised).
Tuning column visibility follows `setlistShowsTuningColumn` (toggle on AND
≥1 song with tuning/capo); tuning/capo stack as lines; `—` for missing
values; break rows are `[LABEL] · [duration] · [comment]` with the duration
always shown; sheet never prints an artist name; durations/runtime/break
formats copy `src/format.ts`.

| artefact | pages (`pdfinfo`) | page size | bytes | compile+PDF (release, this machine) |
| --- | --- | --- | --- | --- |
| `out/short.pdf` (8 songs + 1 break) | 1 | 595.276 × 841.89 pts (**A4**) | 69,745 | ~10 ms |
| `out/long.pdf` (25 songs + 2 breaks) | 2 | 595.276 × 841.89 pts (**A4**) | 106,955 | ~8 ms |

- **Selectable/extractable:** `pdftotext` recovers titles, venue/date,
  numbers, keys, BPM, durations, breaks, footer and `Page N / M`.
  `pdfinfo` reports `Tagged: yes`; `pdffonts` shows subset-embedded
  Liberation Sans (Regular/Bold/Italic). The raster export extracts nothing.
- **Repeated header/footer:** `table.header(repeat: true)` repeats the brand
  row (logo, `SETLIST` kicker, title, venue · date) + the column-label row
  on page 2 (title occurs 4× in `pdftotext out/long.pdf`: 2 headers + 2
  footers). The page footer is pinned in the bottom margin on every page:
  rule, bold title left, `N songs · runtime · StageSheet` right, and
  `Page 1 / 2` / `Page 2 / 2` below right. This replaces the raster
  compositor's crop/stitch and the WebKitGTK `thead`/`tfoot` workaround
  (WebKit bug 17205) with native layout.
- **Rows never split:** the table fragments between rows; song 7 of the long
  sample wraps its title over 3 lines + a comment and stays on one page
  fragment (verified visually via `pdftoppm`; layout confirmed in
  `pdftotext -layout`).
- **Logo:** embedded PNG (`assets/logo.png` = a copy of the repo
  `app-icon.png`, 1024×1024) at 32 mm wide, centred (the sample's
  `setlist.logo` geometry). The PDF embeds the image **once** (plus an alpha
  smask) and reuses it on page 2 (`pdfimages -list`). Typst's `image()` has
  no grayscale filter, so — like the app's `print-safe` rule — the bytes are
  grayscaled in Rust before they reach the `World`, using the `image` crate
  the app core already depends on. Conversion must be **LumaAlpha**, not
  Luma8: plain luma turns transparent logo pixels black (found in this
  spike; CSS `grayscale()` preserves alpha).
- **Speed:** ~8–11 ms compile+export per sample in-process (fonts already
  loaded; a one-shot app invocation would also pay font loading).

## Fidelity vs the raster exporter

| aspect | raster (`exporter.ts`) | this typst spike |
| --- | --- | --- |
| Text | bitmap, not extractable | **selectable, tagged PDF** |
| Page size/count | A4; pages = row-snapped slices | A4 exactly; pages = table fragments |
| Header/footer per page | cropped & composited on every page | native `table.header(repeat:)` + page footer, every page |
| `Page N / M` | stamped vector text in bottom margin | native counter in footer |
| Rows split | slices snap to row tops | table breaks between rows |
| Logo | data-URL `<img>`, CSS grayscale | bytes via `World::file`, Rust-side grayscale (alpha preserved) |
| Column widths | `<colgroup>` presets (e.g. `.cols-5-tuning` 6/50/9/10/9/16) | same preset numbers as table `columns` |
| Margins | `@page 13mm 12mm`; PDF composites full-bleed | 13mm top / 12mm sides mirrored; **bottom widened to 20mm** so the pinned footer fits Typst's footer area (content area 5–7 mm shorter than print.css) |
| Footer content | sheet footer in content + page stamp below | both lines combined in the page footer |
| File size | **unmeasured in this repo** (docs give only 2480×3508 px @300dpi per page; arithmetic: 26.1 MB/page uncompressed RGB — labelled arithmetic, not a measured export) | 69,745 B (1 p) / 106,955 B (2 p), incl. the 1024px logo |
| Speed | needs WebKit raster + canvas slicing (unmeasured here) | ~10 ms in-process |
| PNG export | yes (single tall sheet) | **no** — PDF only |
| Single-page mode | 50–100% auto-fit + <70% hint | **not implemented** (spike is Multiple-style flow only) |

Divergences found while rendering (all minor, all fixable):

- Letter-tracked uppercase headings (CSS `letter-spacing: 0.1em`) extract as
  `SO N G` / `KE Y` in `pdftotext` and don't match a text search for `SONG`.
  Dropping tracking on column headers in vector mode would fix extraction
  at a small visual cost.
- Narrow Tuning column (10%) wraps `Open G` onto two lines at 13pt;
  `DADGAD` (7 chars) overflowed its cell in an early sample. Browser layout
  wraps differently — typst is a second layout engine, so wrapping/metric
  drift vs the HTML preview is inherent and needs paper QA.
- Song comments, break rows, tabular right-aligned numerics, stacked
  tuning/capo lines, kicker/title/meta sizes all match the CSS values
  (26pt title, 13.5pt song titles, 2.8mm row padding, 0.4pt grey row rules).

## Recommendation: offer both — do not replace the raster yet

**Add an opt-in "vector PDF" export; keep the raster as the default.**
Rationale:

1. The payoff is real and proven: selectable, tagged, searchable A4 text at
   ~70–107 KB and ~10 ms, with native per-page header/footer repetition —
   no crop/composite/slice machinery, no WebKit canvas limits, no
   `thead`/`tfoot` engine bug.
2. But replacement is premature: (a) PNG export still needs the raster;
   (b) Single-mode auto-fit (a core sheet behaviour) is unproven in Typst;
   (c) SVG logos are unhandled (see Risks); (d) the HTML preview and a
   Typst export are two layout engines — WYSIWYG parity, currently
   guaranteed by construction in the raster path, becomes "close, paper-QA
   it" forever. Keeping raster default preserves today's behaviour while
   vector export is opt-in.
3. Revisit "replace PDF-only" once Single-fit is prototyped in Typst, SVG
   logos have a path, and the bundle-size cost (below) is accepted.

## Risks / unresolved for a product integration

- **Bundle size:** the spike binary is 54 MB unstripped / **40.6 MB
  stripped**, with a 381-crate dependency tree (`cargo tree`). Most of that
  is the typst stack; the app already pays for `image`. For a small Tauri
  app this is the single biggest cost and needs an explicit decision
  (features trimming, `opt-level`/`lto`/`codegen-units`, or accepting it).
- **Fonts:** the app bundles no fonts today (webview system fonts:
  Helvetica Neue → Liberation Sans). Typst needs font *files* in the
  `World`. Shipping Liberation Sans ×4 styles costs ~1.65 MB unsubsetted
  (typst-pdf subsets on embed, so output stays small); relying on system
  font dirs is not portable to macOS/Windows. Licence: OFL, fine to bundle.
- **SVG logos:** the app stores SVG logos and renders them via `<img>` only.
  The spike proves PNG only; `image` crate greyscaling can't decode SVG,
  and embedding SVG through Typst (resvg) is a different trust surface than
  the webview rule. Needs its own decision (rasterize via resvg, or embed).
- **User-text injection:** this spike generates Typst *source* from sample
  strings and escapes markup (`esc()`: `\ [ ] # * _ \` $ < > @ ~`, newlines
  collapsed). Title `#` unescaped was the first compile error found here —
  real titles are arbitrary user text, so a product version should pass data
  to a fixed template via Typst inputs (`sys.inputs`) instead of generating
  source, and the `World` must serve nothing but the template + logo bytes.
- **Single mode**, **paper QA**, and **cross-platform font metrics** are all
  untested by this spike.

## Artefacts in this directory

- `src/main.rs` — generator + `World` + samples (the whole spike).
- `assets/logo.png` — copy of repo-root `app-icon.png` (sample logo bytes).
- `out/short.pdf`, `out/long.pdf` — generated PDFs (evidence above).
- `out/short.typ`, `out/long.typ` — the generated Typst sources, for
  inspection/fidelity review.
- `Cargo.toml` / `Cargo.lock` — standalone crate, pinned typst 0.15.1.
