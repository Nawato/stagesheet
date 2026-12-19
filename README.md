# StageSheet

[![CI](https://github.com/Nawato/stagesheet/actions/workflows/ci.yml/badge.svg)](https://github.com/Nawato/stagesheet/actions/workflows/ci.yml)

StageSheet is a small, offline-first setlist manager for bands and live
performers. It builds clean, stage-legible setlists and previews them on A4
paper in plain black on white.

Built with **Tauri v2**, **Rust**, **TypeScript**, and **Vite** (vanilla TS,
no UI framework).

## Print guarantee

Plain black text on white paper, always A4 portrait, durations computed by
the Rust backend. The full non-negotiable contract (print output, storage
scope, IPC shape) lives in `SKILL.md`; agent notes in `AGENTS.md`.

## Project layout

```text
index.html               app shell: header, panes, preview toolbar, sheet
src/
  main.ts                app shell, editor, library, artists, pickers, logos
  sheet.ts               renders #setlist-sheet (per-combination col widths)
  pages.ts               paginates the sheet into A4 frames (multiple mode)
  types.ts / api.ts      TS mirror of the Rust models / typed IPC wrappers
  artists.ts             artist name resolution, buckets, logo chain
  backup.ts              versioned one-file backup + restore
  logo.ts / exporter.ts  stored-logo reads / PDF+PNG raster export
  format.ts / dom.ts     duration/date helpers / tiny element helper
  styles/                app.css (chrome + preview) / print.css (@page A4)
src-tauri/
  Cargo.toml             workspace: app crate + crates/stagesheet-core
  src/lib.rs             shared entry (desktop + mobile); main.rs calls it
  src/commands.rs        async #[tauri::command] handlers
  crates/stagesheet-core/  Tauri-free core: models.rs (Artist, Song, …) /
                         storage.rs (JSON persistence) / error.rs (AppError),
                         each with tests; version mirrors the app package
  capabilities/default.json
  tauri.conf.json
tests/
  unit/format.test.ts    Vitest units for duration/capo formatting
  e2e/                   Playwright smoke + fake-IPC feature specs
vitest.config.ts         unit-test config
playwright.config.ts     Chromium E2E config (previews the production build)
docs/                    plans/ (specs + dev plan), status.md (done vs missing)
.github/workflows/       ci.yml (build + unit/E2E + Rust tests), auto-merge.yml, release.yml (v* tags)
SKILL.md                 schema/convention contract for coding agents
AGENTS.md                agent entry point: hard rules, gates, commits
LICENSE                    MIT
```

## Development

Prerequisites: Rust 1.85+, Node 20+, and the Tauri v2 system dependencies
for your platform (on Linux: `webkit2gtk-4.1`, `gtk3`, `libsoup3` dev
packages). The `stagesheet-core` crate (models/storage/error) is Tauri-free:
its tests need none of those GUI libraries, while the full app tests still do.

```bash
npm install
npx playwright install chromium  # once; add --with-deps on Linux for browser libs
npm run tauri dev   # desktop app with Vite HMR
npm run dev         # browser only (degraded, no Tauri backend) for UI work
npm run build       # type-check + production frontend bundle
npm test            # build + Vitest units + Playwright E2E
npm run test:unit   # Vitest units only
npm run test:e2e    # Playwright Chromium E2E only (expects a build)
npm run test:rust   # Rust tests, app + core (needs the webkit2gtk-4.1 dev libraries)
cargo test -p stagesheet-core --manifest-path src-tauri/Cargo.toml  # core only — no webkit2gtk needed
npm run tauri build # desktop bundles
```

`npm test` covers pure formatting units and browser E2E against the production
frontend: degraded no-backend smoke (sheet rendering, breaks, reordering,
auto-fit, A4 print CSS/colors) plus seeded flows using an in-memory Tauri IPC
fake (`tests/e2e/support.ts`). Desktop-only storage/paper QA stays manual.

Every change lands via a topic branch and pull request: `.github/workflows/ci.yml`
runs the required `Frontend build + Rust tests` check on every push to `main`
and every PR (`npm ci`, cached Playwright Chromium install, `npm test` —
build + typecheck + Vitest + Playwright — and `npm run test:rust`). The
`.github/workflows/auto-merge.yml` workflow enables squash auto-merge for
same-repo PRs; remote branches are removed by the repo's
`delete_branch_on_merge` setting. GitHub merges once the check passes; PR CI
is the gate (auto-merges via `GITHUB_TOKEN` may not trigger a post-merge push
run). Direct pushes to `main` are break-glass only. CI does not build
bundles, initialise mobile projects, or sign anything. Releases
(`.github/workflows/release.yml`) run on every `v*` tag: Windows, Linux, and
macOS (ARM) bundles are built and auto-published as GitHub Releases. Keep
`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and
`src-tauri/crates/stagesheet-core/Cargo.toml` versions in sync. Builds are
unsigned. Optional local enforcement: enable
the pre-push hook mirroring the gates with
`git config core.hooksPath .githooks` (bypass once with
`STAGESHEET_SKIP_PREPUSH=1 git push`); it skips markdown-only local ranges.

Mobile: the backend is mobile-ready (shared `lib.rs` + `mobile_entry_point`),
but the platform projects are not generated yet. On a machine with the
matching toolchain (Android: JDK 17+, SDK, NDK; iOS: macOS + Xcode):

```bash
npx tauri android init
npx tauri ios init
npx tauri icon app-icon.png   # regenerate desktop/mobile icon sets
```

## Storage

Everything lives locally under `<app_data_dir>/stagesheet/`: JSON records
(`songs.json`, `artists.json`, `setlists/<uuid>.json`) and logo files
(`logos/<uuid>.<ext>`), all written via temp-file + fsync + atomic rename
under a mutex (parent directory fsync on Unix; Windows has no directory-fsync
equivalent, so that step is a no-op). The frontend `fs` capability is scoped to
`$APPDATA/stagesheet/**`. Logos are content-sniffed (PNG/JPEG/SVG), capped at
5 MiB, downscaled past 1024 px (rasters only; SVG stays vector), stored under
generated names in one pool shared by setlists and artists, and removed only
when nothing references them. Full contract: `SKILL.md` "Storage".

## Library, artists, and scope

StageSheet is artist-first:

- The **landing page** gates startup: create the first artist (name + logo)
  or pick one from the list (logo thumbnails, song/setlist counts) — plus an
  **Unfiled** entry when legacy records have no artist. Artists are managed
  there (inline Edit/Delete with the unfiled consequence named). The header
  picker is the scope switcher; it returns via **Choose artist…**. The setlist
  picker groups its options by month within the active scope (current/future
  months first, then Undated, then past months) while keeping keyboard
  switching and the dirty guard unchanged.
- The library shows only the active artist's songs and combines scope with
  instant search (title, resolved artist, key, tuning, capo), sort, and a "Has
  tuning" filter — all view-only. Songs carry a free-text **Capo** field
  (trimmed, max 24 chars, no transposition logic) in the add form, inline
  editor, and setlist item editor; it prints in the sheet's Tuning column
  (`Drop D · Capo 2`) and rides the Feature 28 copy-editing offer. Rows offer
  Add, Duplicate, inline **Edit**
  (stable id, same validation), and Delete with confirmation. **Paste
  titles** bulk-adds a pasted title list (one per line) after a
  new/already-here preview, in the active artist scope only. Rows also show
  setlist history (`in N setlists · last setlist …`) from saved setlists;
  activating it lists the saved setlists containing that song (`Song.id`
  match only) with date, `Current` when open, and resolved artist/`Unfiled`
  when it differs from the active scope. Choosing one loads it through the
  normal dirty-guarded switch path while keeping the active scope; adding
  songs to a cross-scope open setlist is refused until you switch scope.
  `Not in any setlist` is a muted line for songs not in saved setlists.
  Adding or renaming to a title another song in the scope already has warns
  (inline hint + persistent status) but still saves.
- Saves require an artist: new songs auto-assign the scope artist, legacy
  unfiled records stay listable/restorable until filed (landing offer,
  Unfiled scope, or a setlist's **File under…**). Renaming an artist never
  rewrites songs/setlists (they reference its id; the record name wins for
  display/search/sort). A dangling artist id resolves as unfiled.
- **New** creates an empty setlist in one click; the adjacent **Templates**
  button offers starter break skeletons (a 45-minute set, two sets with an
  intermission, three wedding sets) — breaks only, editable; cancel/Escape
  creates nothing and no template is persisted.
- **Split** sits beside Duplicate: choose the boundary item (dialog labelled
  by song number/title or break) and the tail becomes a new setlist (`X
  (split)` / `X (split 2)`) copying the metadata and sharing the logo file
  while the original keeps the first half and stays open; a break at the
  boundary stays with the first half. Cancel never saves; a dirty editor saves
  only after a boundary is chosen, and handled save failures roll back the new
  half (cleanup failure names the saved orphan).
- The inline library editor's Artist dropdown works in artist scopes too:
  choosing another artist moves the song there on Save (scope counts/list and
  the header `Unfiled (N)` count refresh; the song leaves the current scope)
  while saved setlist item snapshots stay untouched. A legacy same-named row
  adopts the active scope artist in place (status stays “Updated”).
- Setlist items are gig **snapshots**: library edits never silently rewrite
  them. After load/save with matching in-scope copies, one safe-default
  dialog offers to update them (Keep focused; declined copies stay
  byte-identical). Cross-artist propagation offers stay off even after a
  move.
- A setlist's logo resolves own file → artist file → none, at the
  **setlist's own** width/alignment (10–80 mm). Changing an artist's image
  offers Keep (pin the old file per setlist) vs Use new (zero setlist
  writes); **Reset to artist logo** restores the live artist image.

## Backup and restore

The landing card's **Backup** section (**Back up** / **Restore** buttons,
reachable before entering any scope, so a fresh profile can restore first)
writes one human-readable JSON
envelope (`schema_version: 2`): artists, the whole song library, every
setlist, and the referenced logo images embedded as base64. Restore imports
the embedded logos first (through the normal `import_logo` path), then
re-saves each record through the normal commands (artists first), upserts by
id, deletes nothing else, and reports imported/rejected per record; newer
schema versions are rejected with an update message, and schema 1 backups
still restore. Drafts and in-flight writes block both operations with a
titled status.

**Logo images ride along in schema 2**: referenced logos are embedded
(deduped, at most 5 MiB per file and 32 MiB in total; missing or oversized
files are skipped and reported), so a restore on a new device keeps its
logos. Schema 1 backups embed none — same-device restores keep working
there, and new-device logos show the placeholder until re-imported
manually. Details, guards, and version rules:
`SKILL.md` "Backup / restore".

## Printing and exporting

**Print** (first in the preview toolbar, Ctrl/⌘+P routed through the app's
dirty-auto-save print path) opens the native print dialog — the text-sharp
paper path. **Export** renders PDF/PNG at 300 dpi A4 (2480 px wide) with
repeated header/footer, `Page N / M` in PDFs, and an "Open after export"
option. Exported text is bitmap by design. Export also saves a plain-text
(.txt) running order for sharing in chat/mail (no preflight; Markdown
deferred). Per-setlist column toggles and
Single/Multiple page layout apply identically to preview, print, and export.
The editor's optional target runtime compares the running total (breaks
included) against the gig slot; it is never printed. Before printing or
exporting, a preflight dialog lists draft problems (empty order, duplicates,
missing durations/keys, zero-length breaks) with Back / proceed choices.
Mechanics and engine caveats: `SKILL.md` "Sheet markup and CSS" / "Export".

## Tauri commands

Songs/artists: `list_songs`, `save_song`, `delete_song`, `list_artists`,
`save_artist`, `delete_artist`. Setlists: `list_setlists`, `get_setlist`,
`save_setlist`, `delete_setlist`, `reorder_items`, `setlist_duration`.
Logos: `import_logo`, `remove_logo`. See `SKILL.md` "IPC surface" for
argument casing and the `allow_unfiled` allowance. Every command is `async`
returning `Result<T, AppError>`.

## Status

Implemented-vs-missing lives in `docs/status.md`, tracked against the plans
in `docs/plans/`; the open backlog is tracked as GitHub issues mapped there.
Keep them in sync in the same commit as each change.

## License

MIT — see [LICENSE](LICENSE).
