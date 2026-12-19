# Status: implemented vs. missing

Tracked against the in-repo plans:
[`plans/development-plan.md`](plans/development-plan.md) (phases, QA
strategy, risks) and [`plans/upcoming-features.md`](plans/upcoming-features.md)
(feature specs and backlog). Keep them — and this list — in sync in the same
commit as each change.

## Currently implemented

- Tauri v2 desktop app with the `lib.rs` / `main.rs` split needed for mobile targets.
- Corrected data models including key, free-text tuning/capo, logo alignment
  enum, `NaiveDate`, and created/updated timestamps, with migration-friendly
  serde defaults and aliases.
- JSON storage + capability scoping + the full command list in the README.
- Song library with instant search (title, resolved artist, key, tuning, capo),
  view-only sort by title/resolved artist/key/tuning, and a "Has tuning"
  filter that combine with the active artist scope. The library shows only the
  scope's songs (resolved identity), and the badge counts the scope — totals
  live on the landing page. One-click add (auto-assigned to the scope artist),
  inline row editing with the add form's validation and field limits (stable
  id, re-sorted and re-rendered after save, Artist dropdown in every scope:
  moves between live artists in an artist scope or files from Unfiled), per-row duplicate
  under a new id, and delete with confirmation. Free-text tuning and capo (max
  24 chars each; capo trimmed/blank→none, no transposition) are part of search,
  the add form, the library editor, and each setlist song's editor details.
- Managed artist records (name + logo) with logo
  thumbnails, resolved song counts, an inline create/edit form for the name plus
  logo upload/remove/preview on the landing screen (no size controls — width and
  alignment are per-setlist), and confirmed delete. Songs reference artists by id while
  keeping a name snapshot; renaming updates display without rewriting songs or
  setlists, deleting clears references best-effort and reports failures (the
  confirm names the unfiled consequence), and
  legacy free-text artists remain as a display fallback (and a "Keep text"
  option) until adopted. Artist logos share the `import_logo` pool and removal
  skips files any setlist or artist still references. Song and setlist saves
  require an artist record; legacy unfiled records load, list, and restore
  as-is until assigned.
- Setlist editor: title/venue/date, break insertion (custom label, `mm:ss`
  length, comment), up/down + drag reorder, inline BPM/key/tuning/capo editing,
  Comment fields for songs and breaks (max 140 chars) that render on the sheet,
  a `File under…` select while the setlist is unfiled, and logo upload with
  per-setlist width/alignment controls. An optional target runtime (`mm:ss`,
  editor chrome only, never printed) compares the running total — breaks
  included — against the gig slot in the summary (under/over/on target).
  Oversized raster logos are downscaled on import;
  SVG logos stay vector. The logo chain resolves only the image (setlist own →
  artist → none) in preview, print, and export; width and
  alignment always come from the setlist's own config, so the Logo slider and
  radios edit this setlist (10–80 mm) in every case and mark it dirty.
  Uploads keep the displayed geometry, removal resolves back to the artist
  image at that size; only the open draft is marked dirty and the normal Save
  persists the clear (no hidden or cross-record write), and a `Setlist logo` /
  `<name> logo (from the artist)` / `No logo yet` line names the source
  without a shared-size claim. Delete/Discard sits next to Save in the header
  actions (away from Add break) and keeps the existing confirmation for saved
  setlists and unsaved drafts.
- **Duplicate** sits beside **New** and turns the current setlist into a
  preset base: a dirty editor is saved first, then a deep copy is written under
  a fresh id and fresh timestamps. Venue, date, items, logo config (the file
  name is shared, never copied), sheet options, page mode, target runtime,
  and the setlist artist are copied; the clean copy becomes current. Titles
  follow `X` → `X (copy)` → `X (copy 2)` without stacking suffixes, and
  deleting one copy keeps a logo the other still references.
- Paste-to-library bulk add: pasting a title list (one per line) reviews
  new vs already-in-scope titles before writing through the normal
  `save_song` path in the active artist scope (per-title failures continue
  and report; editing, scope switches, and other library writes are refused
  while a batch runs; Unfiled scope refuses with a reason).
- Delete undo for songs/setlists (issue #53 slice 1, desktop QA pending):
  a confirmed song/setlist delete snapshots the cached/persisted record and,
  only after the delete succeeds, offers a session-only **Undo** button beside
  the status line (LIFO stack, no focus steal, idle entries never dirty or
  prompt on close). Undo re-saves the snapshot through the normal `save_*`
  path after a freshness re-read (same id reappearing skips by name); failed
  writes stay pending for retry, and scope switch/entry plus completed
  restore expire entries. Unfiled (`artist_id: None`) deletes offer no Undo
  and setlist deletes drop the "cannot be undone" copy for undoable records;
  an undoable setlist delete defers its own-logo `remove_logo` to expiry
  (a consumed undo never calls it). No model/IPC/schema change.
- Preflight warnings: Print/Export first show a dismissible warning dialog
  when the draft has problems (empty running order, duplicated songs,
  missing duration/key where those columns show, zero-length breaks,
  sub-legibility fit or overfull clipping in Single mode, songs not by the
  scope artist); a clean setlist prints/exports directly, and proceeding
  continues the existing flows unchanged. Print/Export also refuse during
  backup/restore and other locked states.
- Plain-text export: the Export menu also saves a `.txt` running order from
  the current draft (sheet-options visibility mirrored, no per-song artist,
  no preflight, open-after-export honored); Markdown is deferred.
- Per-song setlist history: library rows show `in N setlists · last setlist
  <date>` on their own meta line, derived at render from saved setlists by
  song id (unsaved draft excluded, undated setlists count without a date,
  never labelled "played"); songs in no saved setlist show `Not in any
  setlist`.
- Starter setlist templates (#32): **New** stays one-click Empty; the adjacent
  **Templates** button opens the shared list dialog with break-only skeletons
  (45-minute set: `Break` 5 min; two sets with an intermission: `Intermission`
  15 min; three wedding sets: `Dinner` 30 min + `Break` 15 min). Templates add
  editable breaks only — no songs/title/target/template field — and produce
  an ordinary dirty draft; cancel/Escape creates nothing; both buttons are
  unavailable in the Unfiled scope. The same modal shell now backs the #29
  lookup dialog. No model/storage/schema change; desktop QA pending.
- Feature 27 polish follow-ups (#19, desktop QA pending): stored-logo load
  failures live in `logoPreviewError` and `setStatus()` appends them with error
  kind to later non-error statuses until cleared, so downstream outcomes never
  overwrite refresh warnings; lazy/warmed artist thumbnails re-check the cache,
  revoke duplicates, and use per-file prune generations to discard stale reads;
  `isPristineBlankDraft()` (including no in-flight logo/preview/pending removal)
  suppresses discard/`beforeunload`/blank-Discard prompts only for untouched
  never-persisted drafts; `enterScope()` waits for the first logo under an
  `enteringScope` busy lock before hiding the landing overlay, avoiding the
  create→enter placeholder frame. Desktop QA pending.
- Split setlist (#3, desktop QA pending): the **Split** header button beside
  Duplicate opens a boundary dialog (`aria-haspopup="dialog"`) labelled by
  item identity (`After song N: “Title”` / `After break: Label`) with
  keep/move counts, reading the draft first so Cancel never saves. Choosing a
  boundary splits into two persisted records via `save_setlist`: original
  keeps the first half (boundary breaks stay with it) and stays current/clean,
  new second half gets a fresh id/timestamps, copied metadata/shared logo file,
  and `X (split)` / `X (split 2)` titles with suffix stripping. A dirty editor
  saves after the choice (failed save aborts guidance); no-artist setlists
  refuse before the dialog with a `File under…` status; second half is saved
  first and removed best-effort if shortening the original fails (clean status
  or named orphan). Split shares propagation/export lock disabling. No
  model/IPC/schema change; desktop QA pending.
- Move songs between artists (#13): the inline library editor's Artist
  dropdown works in artist scopes too (all live artists, no `No artist`/legacy
  keep-text option), saving through the normal `save_song` path with mandatory
  `artist_id` and refreshed name snapshot. Resolved-artist comparison picks the
  status: real moves report `Moved “<title>” to <artist>.`, Unfiled filing
  reports `Filed “<title>” under <artist>.`, and legacy same-named adoption
  stays `Updated “<title>” in the library.` (and stays in scope). The song
  leaves the current scope only on a real move; scope counts/list and the
  `Unfiled (N)` picker label re-render (also after library add/duplicate/
  delete), and focus falls back to search when the row disappears. The Unfiled
  scope keeps its filing choices; the Artist label wraps its select and
  duplicate hints span the grid row. Setlist snapshot items stay untouched and
  Feature 28 offers remain filed/in-scope only (none after moving out of
  scope). Desktop QA pending.
- Durable storage writes (#16): shared `write_file_atomic` writes a temp file,
  `sync_all`s it, atomically renames over the destination (Unix and Windows
  replace; old Windows remove-then-rename block removed), removes the temp on
  failure, and fsyncs the Unix parent directory after rename (Windows
  directory sync is a documented no-op). JSON records and logo imports share
  the path; writer mutex/error surface unchanged. Tests cover replacement/valid
  JSON/no temp leftovers and failed-write cleanup; `SKILL.md`/README/
  development-plan risk note updated.
- Capo field (#28): free-text optional `Song.capo` mirroring `tuning`
  (serde default, trimmed both directions, blank → none, save-only ≤ 24 chars,
  no transposition logic), plus TS mirror/backup normalization (schema stays
  1). Add form, inline library editor, setlist item editor/meta, setlist
  library row meta, and library search include Capo; Feature 28 propagation
  copies it both directions. Printing decision: capo prints in the existing
  Tuning column (column appears when any song has tuning or capo; cells stack
  `Drop D` / `Capo 2` lines via shared `setlistShowsTuningColumn()` and
  `songTuningText()`/`songTuningLines()`, while TXT joins with ` · `), no new
  column presets or CSS/sheet structure change beyond `.tuning-line`. Rust
  round-trip/legacy/trim/bound and storage CRUD/resave tests added; desktop QA
  pending.
- Date-grouped setlist picker (#30): the native `#setlist-select` groups
  in-scope setlists by month with localized labels and chronological group
  order (`<optgroup>`): current/future months first (soonest month, dates
  ascending), then `Undated` by title, then past months most-recent first
  (dates descending), with title/id tie-breaks. Malformed/missing dates go to
  `Undated`; an empty scope's blank draft stays a plain option. An
  out-of-scope current setlist stays selectable in its own group; editing the
  current date re-renders the picker. No model/storage/schema change.
- Reverse song lookup (#29): the library history line is a 44px button that
  opens a modal listing the saved setlists containing the song (title, date
  when present, resolved artist/`Unfiled` only when it differs from the active
  scope, `Current` for the open setlist; newest date first, undated last, then
  title), while songs in none show a muted `Not in any setlist` line.
  Choosing an entry loads that setlist through the shared picker/loader
  (propagation/capture guards, dirty-discard confirm, out-of-scope current
  setlist kept selectable), keeping the active scope and refusing new adds to
  an out-of-scope setlist; the unsaved draft never counts and no
  model/storage/schema changed.
- Duplicate-title warning: adding or renaming a library song to a title
  another song in the destination scope already has shows a persistent
  inline hint plus a warning-kind status — never blocking, silent for
  unchanged/case-only edits, the Duplicate action, and paste.
- Per-artist workspace scoping with a landing page for artist
  creation/selection/management (name + logo image, or a selection
  list with thumbnails and song/setlist counts plus per-row Edit/Delete and
  an Unfiled entry — the library-pane Artists section is retired). The header artist
  picker is the scope switcher (artist entries plus `Unfiled (N)`, dirty-guard
  on switch); songs and setlists must belong to an artist on save, legacy
  records stay unfiled until assigned (landing offer, Unfiled scope filing, or
  `File under…`). Artist deletion names the unfiled consequence, nulls
  references through the unfiled allowance, and names the fallback scope in
  the status. The library Artist filter, the
  lock chrome, and the per-setlist Artist select are retired; the summary
  keeps the non-matching count without the `· artist` suffix.
- Per-setlist sheet column toggles for Key, Tuning, Tempo (BPM), Duration, and
  Comment, persisted with the setlist and applied to preview, print, and
  export. Column widths are per-combination presets summing to 100% with the
  `<colgroup>` as the only width source, so the header stays aligned with the
  body in every toggle combination. Title/venue/date and song titles always
  print (the sheet never prints an artist name — the line was redundant in an
  artist-scoped workspace); the Duration column can be hidden, while break
  durations always render.
- Printed sheet artist rule (Feature 31 + hint #18): the sheet never prints a
  per-song artist name (data stays on library/item snapshots); the item
  editor's Artist field carries the visible hint `Not printed on the sheet —
  put on-paper notes in Comment.` and legacy mixed-artist attribution remains
  editor-only (item labels + summary mismatch count). No sheet markup change.
- Validation hardening on save: break length `0..=36000` seconds (the old
  600-minute cap, entered as `mm:ss`), break label ≤ 24 chars, and song/break
  comments ≤ 140 chars (after trim). Break durations render as `11 sec`,
  `10 min`, or `1 min 5 sec` via one shared helper. Old files still load; their
  next save reports the violation instead of truncating. Legacy minute-only
  break JSON loads as × 60 seconds and is re-saved in the seconds shape.
- A4 black-on-white preview with `@page` and `break-inside: avoid` for rows.
  In multiple-page mode every printed page carries its own cloned header and
  footer (paginated frames), so repetition no longer depends on the engine's
  `thead`/`tfoot` support; single-page native print still relies on the
  engine groups (WebKitGTK does not repeat them — WebKit bug 17205).
  The `Tuning` column appears only when its toggle is on and at least one song in
  the setlist has tuning or capo set; its cell stacks `Drop D` / `Capo 2`
  lines, while TXT export joins them with ` · ` via the same shared helpers,
  with no new column preset.
- Single-A4 cap with automatic type shrink: the sheet is locked to one page,
  the table zooms down inside it (minimum 50%) to fit, and the preview label
  mirrors the applied fit.
- Per-setlist Page layout toggle (Single/Multiple). Multiple mode replaces the
  tall sheet in the preview and in print with measured A4 page frames: rows are
  grouped by painted height so none straddles a boundary, and every frame carries
  its own cloned brand header (logo, title, venue/date, column labels) and footer.
  The label reports the actual frame count, matching the exported PDF's pages.
  Single mode keeps the one-page fit and points at Multiple when the required fit
  drops below ~70%. Persisted as `page_mode`, with old files defaulting to Single.
  The fit loop measures the table relative to the preview scale, so the applied
  zoom and overfull warning do not change with the window width.
- PDF and PNG export at 300 dpi A4 (2480 px wide) through `html-to-image` + `jsPDF`. Export
  temporarily lifts the sheet to its natural height, uses an export-only data-URL
  logo, works around WebKitGTK's collapsed `<col>` widths, and restores the
  preview. PDFs composite the captured header/footer on every page with
  `Page N / M` stamped (per-page content ~221 mm after header/footer; raw
  271 mm slices only as fallback), snap to row tops, and PNGs are a single
  full-sheet file (padded to A4 2480 × 3508 when short). A sheet long enough to
  exceed WebKit's canvas-height limit is downscaled proportionally (whole sheet,
  lower effective dpi) instead of clipped. The preview toolbar puts **Print**
  first beside a single **Export** button with an in-place PDF/PNG menu
  (keyboard-operable, Escape returns focus), plus an "Open after export"
  option that opens the saved file in the system viewer through
  `tauri-plugin-opener`. The Print button carries the Ctrl/⌘+P shortcut as a
  hover tooltip. Exported text is bitmap by design.
- Opt-in vector PDF export (#54): the Export menu's `PDF (vector text)` item
  renders selectable-text A4 in Rust via typst (`render_vector_pdf`, adapted
  from the `spike/typst-pdf/` evidence) with embedded Liberation Sans (OFL),
  Rust-grayscaled raster logos, repeated header/footer, and `Page N / M`.
  SVG logos refuse with a direction to the raster PDF; vector text always
  paginates like Multiple mode (Single-fit not applied, stated in the
  success status). Raster PDF stays the default and is unchanged. Accepted
  cost: the typst stack grows the stripped binary by roughly 40 MB (spike
  README measurement), under the owner-approved implementation.
- Printing through the native webview print dialog (Ctrl/Cmd + P); the print
  output follows the selected page layout and remains the text-sharp paper path.
- Frontend test harness (#10): Vitest units for `format.ts` and Playwright
  Chromium E2E against the production bundle (`npm test`, including test
  typecheck). Degraded smoke covers black-on-white A4 sheet/@page, break
  edit/up-down reorder/remove, and applied auto-fit; seeded feature specs use
  a documented in-memory fake Tauri IPC for picker groups, capo, reverse
  lookup, templates, split/rollback, moves/hint, and logo-warning/blank-draft
  flows. Wired into package scripts, the optional pre-push hook, and CI with
  Playwright Chromium cache/install.
- PR delivery workflow: AGENTS.md/SKILL.md require topic branch + PR with
  squash auto-merge; `auto-merge.yml` enables it on `pull_request` for
  same-repo PRs and `ci.yml` runs the required `Frontend build + Rust tests`
  check on every push to `main` and every PR (md paths-ignore removed so docs
  PRs also report). Repo auto-merge and delete-branch-on-merge enabled;
  branch protection requires the check and a PR with 0 approvals (admins
  break-glass; PR CI is the gate since BOT merges may skip post-merge push
  runs).
- GitHub Actions regression gate (`.github/workflows/ci.yml`): Node 20 runs
  `npm ci`, cached Playwright Chromium install, `npm test` (build + Vitest +
  Playwright), and `npm run test:rust` on `ubuntu-latest` with the
  webkit2gtk-4.1 packages, cached npm/Cargo downloads. No secrets, bundles,
  signing, or mobile builds. The job name stays `Frontend build + Rust tests`
  for the protected branch required-check compatibility.
- Dependency-light core crate (#17): `models`/`storage`/`error` moved into
  `src-tauri/crates/stagesheet-core` (serde/chrono/uuid/tokio/image only, no
  Tauri); the app crate re-exports them, so IPC/model/serde behavior and the
  `stagesheet_lib` public names are unchanged. `cargo test -p
  stagesheet-core` runs without webkit2gtk/gtk/libsoup; bare `cargo test`
  still covers both crates (workspace `default-members`), and CI runs a
  separate GUI-free core-test job alongside the unchanged required check.
- Storage size benchmark (#8 step 1, 2026-12-19): a measurement-only example
  (`src-tauri/crates/stagesheet-core/examples/bench_storage.rs`; run from
  `src-tauri/` via `cargo run --release -p stagesheet-core --example
  bench_storage`) times `list_songs`/`save_song` at 1k/10k songs and
  `list_setlists` at 100 setlists against a seeded temp dir. At 10k songs
  both medians were well under the 50 ms interactive thresholds (list
  ~3.7 ms, save ~6.6 ms on the bench machine), so the SQLite migration
  (#8) stays deferred/gated until the measured trigger in the development
  plan; no production storage change. See `plans/development-plan.md`
  "Storage benchmark".
- One-file backup/restore of artists, the whole song library, every setlist,
  and the referenced logo images as a versioned JSON envelope
  (`schema_version: 2`), from a Backup section on the landing card (Back up /
  Restore, same guards and per-record reporting — restore works before
  entering any scope, then the user enters one). Written and read through
  the dialog-scoped fs permission with no new commands or capability widening.
  Export embeds referenced logos as base64 (deduped by file name; at most
  5 MiB per file and 32 MiB decoded in total, in sorted order; missing or
  over-cap files are skipped and reported). Restore validates records,
  imports referenced embedded logos through `import_logo` before saving
  (references rewritten to the returned stored name; failures keep the
  original file name and are reported per file), then re-saves records
  through the normal commands (artists first, unfiled records through the
  allowance), and reports imported/rejected counts; newer schema versions
  are rejected with an update message, and schema 1 backups still restore
  with no embedded logos (manual re-import on a new device).
- Pre-restore safety snapshot (#53 slice 3): restore first captures the
  persisted state as a schema-2 envelope (offered as a `…before-restore…`
  file through the dialog save, never required) and holds it in memory for
  a 44px **Undo restore** button beside the status line. Undo restore
  re-saves snapshot ids only (records created since under new ids stay),
  consumes the snapshot, survives scope entry/switch, and completed
  restores clear session Delete undo after adoption.
- v0.3.0 review hardening: an export capture snapshots the editor state and
  locks item editing, meta inputs, and scope switching until it restores;
  scope switches refuse during backup/restore (and vice versa); the Logo
  alignment radios joined the width slider on the displayed logo (both now
  edit per-setlist geometry — Feature 29); a dangling artist id resolves as unfiled with no legacy-text
  fallback for songs and setlists alike (the landing assign offer lists only
  true-`None` records); backup/print/duplicate auto-save failures on the
  artist check name the filing next step; New in the Unfiled scope keeps an
  adjacent hint plus Unfiled empty-state guidance copy and announces on
  attempted activation;
  song/setlist titles trim on save like artist names and `allow_unfiled` is
  documented as UX-convention trust; blob-URL caches are pruned on logo
  delete/replace; `parseDuration` rejects empty colon parts, blank duplicate
  song titles fall back to `Untitled song`, artist option labels trim,
  `beforeunload` covers open song/artist/landing drafts, `#setlist-sheet`
  is a landmark region, and landing Ctrl/Cmd+S routes to artist create.

- UI polish + language pass (Feature 26): the export menu is right-anchored
  in the right-aligned toolbar; icon-button rows (running-order, library,
  landing manage) use 8px separation; the header reads as scope selects
  beside a New/Duplicate/Save/Delete group (divider, heavier Delete, and the
  four buttons wrapping as their own group at narrow widths); the landing
  card is vertically centered (top-pinned on overflow) with display type for
  the title and one label token in the form; the logo showing line sits
  adjacent to the width/alignment controls and `.logo-row` wraps at
  editor-pane widths. The column toggle and sheet heading read **Duration**
  (internal `cols-*-time` class names unchanged); the preview toolbar carries
  the Print-vs-Export guidance line and the Unfiled library empty state names
  the glossary. Out of scope as specced: undo, S/M/L sizing, vector PDF,
  mobile, SQLite.

- Per-setlist logo size (Feature 29): the artist record keeps the logo image
  only — artist `width_mm`/`alignment` stay serialized but are render-dead, and
  the landing create/edit forms show name + upload/remove/preview with no size
  controls (new artists save 40 mm / Center; edits preserve stored geometry).
  `resolveSetlistLogo()` resolves only the file (own → artist → none), while
  width and alignment always come from `setlist.logo`; the Logo slider/radios
  edit the draft in every case (clamped 10–80, dirty + sheet re-render), upload
  keeps the geometry, and removal resolves back to the artist image at the
  setlist's size; only the draft is cleared and the normal Save persists it
  (no hidden or cross-record write). The showing line names provenance without a shared-size
  claim, and a silent first-startup migration copies a live artist's
  width/alignment into logo-less setlists still at exactly 40 mm / Center,
  guarded once by a UI-level localStorage key that also records failed ids for
  targeted retries (no schema/model marker, schema bump, or status message).
  New/reset 40 mm / Center setlists keep their value while that key exists. Out
  of scope as specced: S/M/L sizing, bulk resize, logo bytes in backups,
  export/print layout changes.

- Artist-creation logo fix (Feature 27): scope entry, startup, New, and
  Delete/Discard await the resolved logo load even for dirty drafts, so a blank
  setlist pre-assigned to an artist shows that artist's image at the setlist's
  own geometry. Artist create/edit saves warm the saved thumbnail blob URL and
  prune the replaced/removed one; inline Edit awaits the resolved-preview
  refresh before its status, covering rename, image swap, and removal.
  `refreshLogoIfChanged()` reads the replacement file before revoking the
  displayed blob URL, so own-logo removal falls back to the artist image and an
  artist swap updates without a placeholder flash; local upload previews still
  win until Remove/Reset stops them, and export keeps the data-URL/resolved-file
  path. Desktop QA gates 1–6 remain pending (no desktop session in this
  environment).

- Opt-in library ⇄ setlist song sync (Feature 28, Done (desktop QA pending)):
  a successful library save offers to update differing in-scope setlist copies,
  and an explicit setlist Save offers once per changed song (field blur, Print,
  Duplicate, Back up, File under…, and auto-saves never offer). Keep is focused;
  Enter/Escape keep unless focus was explicitly Tabbed to Update, where the
  focused button activates (Escape always keeps); the background is inert, and
  a pending dialog counts as unsaved work. Setlist→library compares only title,
  BPM, key, tuning, capo, duration, and comment against the pre-save item (or
  the library song for a new setlist/item), ignores artist identity, and copies
  only the effective fields onto a filed library song through `save_song`
  (never `allowUnfiled`); the body uses neutral "library copy is different"
  wording. Library→setlist writes every clean target through `save_setlist`
  with the matching snapshots replaced, skips a dirty current setlist, and
  re-reads each target before writing (`Skipped …: changed while updating.`).
  Accepted batches hold a `propagationBusy` editor/cache lock and guard
  save/delete/duplicate/New/scope/print/export/File under…/library/backup with
  `Updating setlist copies — wait for it to finish.` Unfiled, other-artist, and
  legacy/unfiled/dangling library copies never offer; there is no silent sync
  or global toggle, and accept re-renders the preview. Desktop QA pending.

- Artist-logo propagation + Reset (Feature 30, Done (desktop QA pending)):
  the artist image stays live for every setlist without its own logo. A changed
  or removed non-null artist image offers Keep (default, focused) vs Follow
  once per edit from the landing inline Edit Save. The dialog is outcome-framed
  (`Keep the old logo on N setlists?`; followers now show the new image or
  `No logo yet`; confirm is `Use new logo` / `Leave them without a logo`).
  Follow writes zero setlists; Keep pins the old file as each affected
  setlist's own logo with one `save_setlist` per target, preserving its
  width/alignment and display pixels. A clean open setlist may be pinned; a
  dirty one still at no own logo is pinned in its draft and reported
  save-to-apply (never auto-saved), while a dirty draft with a different own
  logo skips/reports. The old file is retained on any skip, draft pin, or
  failure; a blocked/failed Keep stores a
  `{ artistId, oldFileName, targetIds }` retry record (one per artist) in
  device-local `localStorage` (`stagesheet.pendingLogoPin` — UI state, never
  backup or user data, corrupt/missing entries dropped) and opening Edit
  retries the choice, including after a restart (the old file is retained
  throughout).
  Addition (`None` → image) never
  prompts; own-logo, other-artist, and Unfiled setlists are never counted or
  written. Accepted pins hold the `propagationBusy` lock, show
  `Restoring the old image on N setlists…`, and keep a visible landing overlay
  inert; target writes re-read the cache (`Skipped …: changed while
  updating.`). The Logo fieldset gains a native-disabled **Reset to artist
  logo** button plus the `No artist logo — add one to “<Name>”, then use Reset
  to show it here.` hint. Reset adds the abandoned own file to
  `pendingLogoRemovals`, keeps geometry, and saves through the normal setlist
  Save; `setlistLogoBusy` blocks Remove/Reset during a logo import. Desktop QA
  pending.
- Desktop workspace frame: at 1241px and wider the three columns fill the
  window height and each scrolls independently (body locked, preview tray
  scrolls the A4 frame); below that the page scrolls as before. The preview
  toolbar collapses to one row over a status/guidance line, and the old Page
  layout / Sheet columns fieldsets merge into one **Sheet** strip (a Pages
  segmented control plus a Columns group) keeping the same control ids and
  hint text. The library list drops its inner 340px scroll cap, so the library pane
  is the only scroller. `print.css` resets `html`/`body` overflow in print so
  the locked frame can never clip paper. No Rust, model, IPC, storage, schema,
  backup-envelope, CSP, or fs change.
- Quiet workspace actions: library-row Add buttons are borderless at rest
  (hover restores the secondary fill, target and label unchanged), the Add-song
  submit is secondary so the app-bar Save is the only filled pine control at
  rest (the library inline editor keeps its own primary Save while open), the
  preview Sheet fieldset is flattened with its legend raised to section-heading
  weight, and the search placeholder shortens to "Search songs…". No Rust,
  model, IPC, storage, schema, backup-envelope, CSP, or fs change.
- Workspace polish: untyped text inputs (song add form, setlist title/venue,
  artist name fields) join the 44px field style through `input:not([type])`
  instead of rendering at the 26px UA default (explicit `type="text"` added at
  the creation sites); the library and running-order metadata drop the artist
  only when it repeats the active scope or filed setlist artist, so legacy
  unfiled and divergent guest rows keep it, ending the truncated and wrapped
  lines, and the library meta takes tabular numerals. The documented Wash/Card Tint
  colors become `--wash`/`--card-tint` tokens, replacing near-match one-offs.
  No Rust, model, IPC, storage, schema, backup-envelope, CSP, or fs change.
- Ctrl/Cmd+P runs the app's print path (`printCurrent`: dirty auto-save, fresh
  sheet render, then the native print dialog) instead of the bare webview
  shortcut; a pending choice dialog swallows it. No Rust, model, IPC, storage,
  schema, backup-envelope, CSP, or fs change.
- Accessibility conformance target + audit (#21): `PRODUCT.md` now records
  WCAG 2.2 AA for app chrome (printed/exported sheet excluded — see the audit
  table below). Docs-only; open gaps are listed as follow-ups, not fixed here.
- Custom confirm dialogs (#41): all six native `window.confirm` sites
  migrated to `showConfirmDialog` on the `showChoiceDialog` machinery —
  dirty-discard (incl. picker/New/scope-switch/landing-entry guards),
  setlist delete/discard, library song remove, artist delete, backup
  restore, and the unfiled-assignment offer — with safe-default **Cancel**
  focus, inert background, focus trap/restore, and Escape = cancel; message
  copy (counts/consequences) verbatim, destructive confirm labels per site.
  Native confirm cannot be verified in desktop webviews from the test
  environment and broke the house dialog pattern, so it is banned by
  `SKILL.md`. Playwright now drives the real dialog (`#19` discard-cancel,
  `#41` library-delete cancel+confirm); desktop focus behaviour stays
  unverified like the other custom dialogs. No model/storage/IPC change.
- Artist-delete undo (#53 slice 2, desktop QA pending): deleting an artist
  snapshots the artist and referencing songs/setlists before the nulling
  loop; the slice 1 Undo offer restores the artist first, then re-files
  only records still matching their expected post-delete version (skips by
  name for interim edits/deletes, failed writes stay pending for retry),
  defers the artist logo removal to entry expiry, restores a dirty open
  draft's nulled assignment save-to-apply, and never recreates Feature 30
  pin retries. The delete's own scope fallback does not expire the entry,
  and re-filing uses the normal save path (no fourth `allow_unfiled`).
- Item-editor focus and validation (#44, #42): keyboard reorder/remove in the
  running order restores focus to the equivalent rebuilt control — the same
  action on the moved row (falling back to the opposite move at an edge, then
  its summary) and, on remove, the summary of the row that took its place
  (Add break when the list empties) — instead of dropping focus to `<body>`;
  mouse and drag behaviour are unchanged. An invalid item song duration now
  carries `aria-invalid="true"` (cleared when valid) via the shared
  `markFieldInvalid` signalling alongside the existing border class and error
  status, mirroring the library editor.

### Accessibility audit (#21, 2026-12-19)

Code audit of app chrome against WCAG 2.2 AA (`index.html`, `src/main.ts`,
`src/styles/app.css`). Verdicts: Pass = code evidence meets the criterion;
Gap = code evidence falls short; Unverified = needs a desktop session with the
real webview/assistive technology. Text-contrast ratios were computed from the
`:root` token hex values in `app.css`.

| Path / requirement | Evidence | Verdict |
| --- | --- | --- |
| Landing overlay: modal semantics, background `inert`, focus entry/exit, Escape | `index.html` `#landing-card` (`role="dialog"`, `aria-modal`, `aria-labelledby`); `syncLandingInert`/`renderLanding`/`closeLanding`/`enterScope` in `main.ts` (header/main inert, first control focused, focus returns to the scope switcher, Escape closes a reopened landing, open edit draft cancels first) | Pass in code + Chromium (#46: inert, focus entry/return, Escape, Tab wrap at both edges — the missing trap was found and fixed in the #46 lane); real-webview behaviour Unverified — desktop QA |
| Choice dialogs (`showChoiceDialog`): initial focus, trap, Escape/Enter, `aria-modal` | `main.ts` `showChoiceDialog` (`role`/`aria-modal`/`aria-labelledby`/`aria-describedby`, header/main + landing inert, initial focus on Keep, Tab trap + focus-in guard, Escape always keeps, Enter keeps unless confirm was Tabbed to, `restoreFocus` on close) | Pass in code + Chromium (#46 trap/inert/Escape/restore verified headless); desktop focus behaviour Unverified |
| List dialogs (`showListDialog`: templates #32, reverse lookup #29) | `main.ts` `showListDialog` (same inert/trap/restore machinery, Escape/cancel resolve null, entry `aria-current`) | Pass in code; desktop focus behaviour Unverified |
| Discard/delete/restore/assign confirms | Migrated in #41 to `showConfirmDialog` on the `showChoiceDialog` machinery (`confirmDiscard` incl. picker/New/scope-switch/landing-entry guards, `deleteCurrent`, `deleteLibrarySong`, `deleteArtist`, `restoreLibrary`, `maybeOfferUnfiledAssignment`); no native `window.confirm` remains | Pass in code; desktop focus behaviour Unverified (as for the other custom dialogs) |
| Export menu: keyboard, Escape returns focus | `index.html` Export button (`aria-haspopup="menu"`, `aria-expanded`, `aria-controls`) + `role="menu"`/`menuitem` items; `openExportMenu`/`closeExportMenu`/`focusExportMenuItem` in `main.ts` (Arrow/Home/End, Escape returns focus to Export, Tab/outside closes) | Pass |
| Inline editors — labels | `index.html` `label for=` on all static fields; dynamic fields via `labeledField`/`textField` (wrapping `<label>`) and `htmlFor` labels in the landing create/edit forms (`buildLandingCreateForm`, `buildLandingArtistEditForm`) | Pass |
| Inline library/artist editors — focus, Escape, validation | `buildLibraryEditor`/`focusLibraryEditor`/`cancelLibraryEditor`/`focusLibraryEditButton` in `main.ts` (first input focused, Escape cancels back to Edit, invalid fields get `aria-invalid` + status + focus, focus memory across re-renders); `cancelArtistEdit` returns focus to the artist Edit button | Pass |
| Setlist item editors + reorder/remove | Native `<details>`/`<summary>` (`buildSongItem`/`buildBreakItem`, 44px summary in `app.css`); ↑/↓ `actionButton`s with `aria-label` as the keyboard alternative to drag (`buildItemActions`, grip `aria-hidden`); `moveItem`/`removeItem` restore focus after `renderItems` (`captureItemActionFocus`/`focusItemAction`, summary fallback) and the song-duration field uses `markFieldInvalid` (`aria-invalid`) (#44/#42) | Pass in code + Playwright (#44/#42); desktop `:focus-visible` Unverified — desktop QA |
| Scope switching + dirty guard announcements | Native labelled `<select>` (`#setlist-artist-filter`); `switchScope` dirty guard is the native `confirmDiscard`; blocked switches announce via `setStatus` error; a successful switch announces `Switched to <artist\|Unfiled> scope.` (#45) | Pass (#45; direct `dirty` assignments and the `enterScope` landing path unchanged); real screen-reader announcement Unverified — desktop QA |
| Status announcements | `index.html` `#status` (polite) plus an always-present `#status-alert` (`role="alert"`) for errors and `#dirty-indicator` as a polite live region; `setStatus` mirrors errors assertively with clear-then-set repeats and `markDirty` announces only on clean→dirty (#45) | Pass in code + headless DOM-sequence test (#45); real screen-reader behaviour Unverified — desktop QA |
| Keyboard focus visible, focus order | Global `:focus-visible` 3px ring in `app.css` (also `.segmented input:focus-visible + span` for the hidden radios); no positive `tabindex`, no `outline: none` in `src/` | Pass in code + Chromium (#46: keyboard ring 3px solid; programmatic-focus behaviour recorded as Chromium does it); after-programmatic-focus in real webviews Unverified — desktop QA |
| Target size (WCAG 2.2 AA 2.5.8: 24px minimum) | `--tap: 44px` applied to `.btn`, fields/selects, `.icon-button`, segmented spans, `.check` labels, summaries, export items, dialog entries, `::file-selector-button`, and `.song-history-button` (`line-height: var(--tap)`) in `app.css` | Pass — AA and the house 44px rule (former `::file-selector-button` 38px and `.song-history-button` 42px exceptions raised to `--tap`, #47) |
| Text contrast (1.4.3: 4.5:1 normal text) | `:root` tokens in `app.css`: `--ink` ≥14.85:1, `--ink-soft` 5.13:1 on `--canvas-deep` (5.71:1 on `--canvas`, 6.62:1 on paper), white on `--accent` 8.51:1, `--danger` 7.76:1, `--warn-ink` on `--warn-bg` 7.20:1, `--success-ink` 7.98:1 | Pass |
| Non-text contrast (1.4.11: 3:1 for UI boundaries) | `--line #827c70` is 4.15:1 against paper (3.58:1 `--canvas`, 3.97:1 `--card-tint`, 3.21:1 `--canvas-deep` — worst-case background) and `--line-strong #776f60` 4.97:1 against paper (3.85:1 `--canvas-deep`) — the resting/hover borders of fields and buttons in `app.css`; `.btn-danger` border `#8e7771` is 4.18:1 against paper (3.23:1 `--canvas-deep`), hover `#92665b` 4.91:1 / 3.80:1. The focus ring `--focus #0b63c5` is 5.03–5.82:1 against its backgrounds | Pass — resting/hover borders of solid-boundary controls reach 3:1 on every background they sit on (#43; borderless quiet/icon buttons identify by glyph/label until hover; focus indicator passes) |
| Reflow / 200% zoom (1.4.10, 1.4.4) | `index.html` viewport has no `maximum-scale`/`user-scalable=no`; breakpoints at 1240/820/520px in `app.css` stack the panes (`minmax(0, 1fr)`), page scrolls below 1241px | Pass by inspection + Chromium (#46: 320px no h-overflow; 200% zoom via 400px viewport fallback after CDP pinch-zoom proved layout-preserving only); real-webview zoom Unverified — desktop QA |
| Reduced motion (2.3.3 spirit; no essential motion) | `@media (prefers-reduced-motion: reduce)` in `app.css` plus `matchMedia` checks shortening the dialog close delay in `showChoiceDialog`/`showListDialog`; animations are opacity/`translateY` only (100–140ms) | Pass |
| Headings, landmarks, name/role/value, colour not alone | `header`/`main`/`aside`/`section` with `aria-labelledby` pane headings, `h1`→`h2`→`h3` order in `index.html`; brand SVG `aria-hidden`, logo previews `alt=""`, icon buttons `aria-label` (`actionButton`, library/landing row builders); dirty/invalid/selected states always pair colour with text or a native checked state | Pass |
| Sheet preview, print, PDF/PNG export | Black-on-white A4 print contract (`#setlist-sheet`); PDF/PNG export is a 300 dpi bitmap (`exportCurrent`), native print is the text-sharp path, TXT export is plain text (`exportTextCurrent`) | Excluded — print contract, outside the WCAG 2.2 AA chrome target; raster text is not machine-readable and is not claimed as AA |

Open gaps from this audit (file as follow-up issues; not fixed in #21):

1. Desktop QA still unverified: `inert`/focus trap and `:focus-visible` after
   programmatic focus in WebKitGTK/WebView2/WKWebView, native select/file-input
   behaviour, screen-reader announcements, 320px reflow, 200% zoom (#46). All
   code-level audit gaps above are fixed (#41–#45, #47).

## Still missing (per plan)

Tracked as GitHub issues since 2026-12-19 (the backlog moved out of this file):

- Pending desktop QA (Features 27/28/30/31) — #2. Split helper fixed,
  desktop QA pending — #3.
- Android/iOS initialization + native share — #5. Signing/notarization (P3) — #6
  (unsigned tag-push automation via `.github/workflows/release.yml` exists).
- Also tracked: auto-update #7 (decided 2026-12-19: automatic checks
  rejected, manual check deferred until #6 signing; see decision bullet
  below), SQLite #8 (benchmarked 2026-12-19,
  migration deferred), stale README backup docs #20, a11y
  conformance target #21 (recorded 2026-12-19; code-level audit gaps fixed
  in #41–#45/#47, desktop verification tracked as #46), Dependabot #22.
  Waived Feature 27 items #19 are fixed
  in code with desktop QA pending (kept open until verified).
- Decision records (2026-12-19): #12 S/M/L presets and all four #14
  propagation follow-ups (per-setlist picker, subset picker, cross-artist
  propagation, “don't ask again”/auto-sync) rejected — the current
  Feature 28/29/30 contract stands, no schema change; #11 undo recorded as
  a design decision (session-only Delete undo landing as follow-up slices;
  Restore safety via a pre-restore backup snapshot, no undo stack) — tracked
  as #53. See the issue #11/#12/#14 sections in
  `plans/upcoming-features.md`. #7 auto-update decided 2026-12-19:
  automatic/background checks rejected permanently (offline-first), and
  any opt-in manual check deferred until #6 signing/notarization and
  private-key custody exist — if ever adopted, user-initiated only via a
  GitHub Releases static `latest.json` endpoint, rollback by manual
  reinstall of the previous release with the backup-schema caveat (newer
  backups are rejected by older builds). See the issue #7 section in
  `plans/upcoming-features.md`.
- Suggested additions (2026-12-19; #23 paste bulk add, #24 runtime target,
  #25 preflight, #26 text export, #27 per-song history, #28 capo field, #29
  reverse lookup, #30 date-grouped picker, #31 duplicate-title warning, and
  #32 starter templates): all implemented above.
