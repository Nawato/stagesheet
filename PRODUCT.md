# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: the gigging band member — a guitarist, singer, or other player who
performs in one or more bands and maintains their own songs and setlists. They
use StageSheet at home or in the studio, typically days before a gig, to prepare
a running order and print the sheet they bring to the show. Their job: keep a
reusable song library, assemble the setlist for a specific date and venue,
account for breaks and total runtime, and produce a clean A4 page.

No secondary audience has been confirmed. Do not assume bandleaders, tour
managers, or phone-on-stage use without checking.

## Product Purpose

StageSheet turns a band's song library into a print-ready A4 setlist without a
spreadsheet, word processor, or design tool. Success means the sheet prints
clean the first time, the running order and computed durations match the plan,
and the same songs can be reused for the next show.

## Positioning

StageSheet combines three things that are usually separate: a guaranteed
black-on-white A4 print pipeline, an offline local-only library with no account
or network dependency, and a reusable song catalog scoped to the artist/act. The
printed sheet is the output, not an afterthought; the data stays on the device
unless the user exports or backs it up.

## Operating Context

- Desktop Tauri app used at home or in the studio, typically days before a gig.
- The paper path is the native print dialog (A4, black on white); PDF/PNG export
  saves a file for sharing or later printing.
- Setlists are built from a reusable library, with breaks, timing, key, tuning,
  tempo, duration, and comments as needed.
- Logos are imported from local image files; backups are a single local JSON
  file.
- No on-stage, phone, cloud-sync, or multi-user workflow has been confirmed.

## Capabilities and Constraints

- Tauri v2 desktop app: Rust backend, vanilla TypeScript + Vite frontend. The
  backend is mobile-ready, but Android/iOS projects are not initialized.
- Hard print contract: `#setlist-sheet` and paginated frames stay black on
  white, A4 portrait, with `@page` margins; total duration is computed in Rust.
  Single-page mode shrinks type to fit; multiple-page mode paginates with
  repeated headers and footers.
- Local-only data: storage lives under the app-data directory; no accounts, no
  cloud, no network permission. Backup/restore is a versioned JSON envelope;
  since schema 2 it embeds the referenced logo images.
- Artist-first workspace: a landing page selects the act; songs and setlists
  must belong to an artist on save; legacy/unfiled records load and can be filed
  later. Library-to-setlist song synchronization is explicit and opt-in, never
  silent.
- The library supports search, sort, tuning filter, inline editing, duplication,
  and deletion. Setlists support reorder, breaks, per-setlist sheet columns,
  logo geometry, and single/multiple page layout.
- Validation runs on save only: old files always load; invalid values fail the
  next save with a named error instead of being silently truncated.
- Existing accessibility baseline: 44 px targets, visible keyboard focus,
  dialog/menu/select ARIA, and an inert background for modal dialogs.
- Accessibility conformance target (issue #21, recorded 2026-12-19): WCAG 2.2 AA
  for the app chrome — every interactive screen surface. The 2026-12-19 audit in
  `docs/status.md` found gaps (non-text border contrast, focus loss on item
  reorder/remove, native-confirm paths, and status-announcement limits), so the
  target is recorded but conformance is not yet claimed; it also needs desktop
  QA of `inert`/focus behaviour in the real webviews. Explicit exception: the
  printed/exported sheet is outside the target. It is the black-on-white A4
  print contract with a fixed layout whose type shrinks to fit. Raster PDF/PNG
  export is a 300 dpi bitmap — its text is not selectable, searchable, or
  machine-readable and does not meet AA as a document. Native print is the
  text-sharp paper path; TXT export is a plain-text alternative for the running
  order, not a layout-identical sheet.
- Out of scope so far: undo, S/M/L logo presets, vector/selectable PDF text,
  SQLite, mobile builds, signing/notarization.
- Licensed MIT; releases are unsigned.

## Brand Commitments

- Name: StageSheet.
- Existing tagline: "Setlists that print clean."
- Existing identity assets: the SVG brand mark in `index.html` and
  `app-icon.png`, which generates the desktop/mobile icon sets.
- No formal voice guide or additional brand constraints have been recorded.

## Evidence on Hand

- No testimonials, customer names, press coverage, benchmarks, or public user
  quotes are stored in the repo. Do not fabricate them.
- `docs/plans/development-plan.md` references real German user feedback folded
  into Features 14–18, but the raw feedback is not stored; cite only what is
  documented.
- The specs and status files (`SKILL.md`, `README.md`, `docs/status.md`,
  `docs/plans/`) are the primary evidence for product behavior.

## Product Principles

1. **The paper is the product.** A clean, legible, correctly paginated A4 sheet
   outranks every screen-side convenience.
2. **Local by default.** No account, cloud, or network dependency; user data
   stays on the device and remains portable through backup and export.
3. **One act, one library.** Scope work to the artist on stage so songs are
   reused, not retyped.
4. **Never lose or silently rewrite user data.** Load old files, validate on
   save, and make cross-record updates explicit.
