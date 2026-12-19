# StageSheet — agent contract

This file pins the data contract and non-negotiable design rules. Read it before
editing models, storage, IPC, or the printable sheet.

## How to use this file

Read "Hard rules" always, then only the section for your task:
models/serde -> "Data contract"; persistence -> "Storage" + "IPC surface";
sheet/print CSS -> "Sheet markup and CSS"; raster export -> "Export";
backup envelope -> "Backup / restore"; gates -> "Tests that must stay green".
Each rule is stated once, in its canonical section; later sections
cross-reference by name instead of repeating it.

## Hard rules

1. **Print output is black on white on A4.** `@page { size: A4 portrait; margin: 13mm 12mm; }`.
   Never add a dark-stage theme, gradient, or colour-dependent styling to
   `#setlist-sheet`, `.sheet-page`, or anything inside them.
2. `#setlist-sheet` is the printed node in Single mode; in Multiple mode the
   `#sheet-pages` frame stack is printed instead (the tall sheet stays the
   export/measurement source and is hidden in print). UI chrome may be themed;
   neither the sheet nor the frames may.
3. Duration is computed in Rust, never only in the UI:
   `sum(song.duration_secs or 0) + sum(break.duration_secs)`.
4. All storage lives under `<app_data_dir>/stagesheet/`; the frontend `fs` capability
   is scoped to `$APPDATA/stagesheet/**`. Do not widen it. The only device-local
   UI state outside it is: the Feature 29 one-time logo-geometry upgrade guard in
   `localStorage` (`stagesheet.logoGeometryMigrated`), and the Feature 30 pending
   Keep/Follow logo-pin retries in `localStorage` (`stagesheet.pendingLogoPin`,
   one `{ artistId, oldFileName, targetIds }` record per artist — corrupt/missing
   state is treated as no records, wholly corrupt state is cleared, and invalid
   entries are dropped on read). Neither is user data, neither
   enters the backup envelope, and the backend never reads either.
5. Every Tauri command is `async` and returns `Result<T, AppError>`.
6. Logos are rendered only via `<img src>` (blob/data URLs). Never inline SVG
   markup into the DOM: stored SVGs may contain scripts, and `<img>` is the
   one context where they cannot execute.

## Data contract (`src-tauri/crates/stagesheet-core/src/models.rs` and `src/types.ts`)

```rust
pub enum LogoAlignment { Left, Center, Right } // Center is the default

pub struct LogoConfig {
    pub file_name: Option<String>, // plain name inside <app_data>/stagesheet/logos/
    pub width_mm: f32,             // 10.0..=80.0 (per-setlist display geometry)
    pub alignment: LogoAlignment,
}

pub struct Artist {
    pub id: uuid::Uuid,
    pub name: String,          // trimmed, non-empty
    pub logo: LogoConfig,      // file shared with setlists; width/alignment render-dead
}

pub struct Song {
    pub id: uuid::Uuid,
    pub title: String,
    pub artist: Option<String>,        // display snapshot / legacy free text
    pub artist_id: Option<uuid::Uuid>, // artist record; missing in old files
    pub bpm: Option<u16>,
    pub key: Option<String>,       // e.g. "Em"
    pub tuning: Option<String>,    // e.g. "Drop D"; trimmed, ≤ 24 chars
    pub capo: Option<String>,      // e.g. "2"; trimmed, ≤ 24 chars; prints in Tuning column
    pub duration_secs: Option<u32>,
    pub notes: Option<String>,     // "Comment" in the UI; ≤ 140 chars
}

pub struct SheetOptions {
    pub show_key: bool,       // every field defaults to true
    pub show_tuning: bool,
    pub show_tempo: bool,     // Tempo (BPM) column
    pub show_duration: bool,  // Duration column
    pub show_comment: bool,   // song/break comments + break label
}

pub enum SetlistItem {
    Song(Song),
    Break {
        duration_secs: u32,         // 0..=36000, checked in Setlist::validate
        note: Option<String>,       // "Comment" in the UI; trimmed, ≤ 140 chars
        label: Option<String>,      // e.g. "Intermission"; trimmed, ≤ 24 chars
    },
}

pub enum PageMode { Single, Multiple } // Single is the default

pub struct Setlist {
    pub id: uuid::Uuid,
    pub title: String,
    pub venue: Option<String>,
    pub date: Option<chrono::NaiveDate>, // "YYYY-MM-DD"
    pub items: Vec<SetlistItem>,
    pub logo: LogoConfig,            // serde alias: logo_config; per-setlist geometry
    pub sheet_options: SheetOptions, // missing in old files -> all true
    pub page_mode: PageMode,         // missing in old files -> Single
    pub target_runtime_secs: Option<u32>, // missing in old files -> None = no target; editor chrome only, never printed
    pub artist_id: Option<uuid::Uuid>, // setlist's own artist; missing -> None = unlocked
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub updated_at: chrono::DateTime<chrono::Utc>,
}
```

Serde notes:

- `SetlistItem` uses serde's default externally tagged form:
  `{"Song": {...}}` and
  `{"Break": {"duration_secs": 600, "note": null, "label": null}}`.
  A missing `note`/`label` deserializes to `None` (old files stay valid).
  `SetlistItem` derives `Serialize` and deserializes through a manual
  implementation: breaks accept the pre-Feature-17 `duration_mins` payload and
  convert it × 60, while `duration_secs` wins when both fields exist. Writing
  always emits `duration_secs` only, never `duration_mins`. A break with neither
  field is malformed and rejected. The legacy conversion saturates at `u32::MAX`
  so any old u32-sized minute value still loads; validation then rejects it on
  the next save (save-only, like all bounds).
- `LogoAlignment` deserializes case-insensitively (`"left"`, `"Left"`, `"CENTER"`).
- `Song.key` and all optional fields default when missing.
- `Artist.name` is trimmed in both directions; a whitespace-only name loads as
  an empty string and fails `Artist::validate()` on its next save (clear artist
  name error). There is deliberately no invented maximum length.
- `Artist.logo` shares `LogoConfig` storage/validation (plain file name,
  10..=80 mm, alignment enum; missing logo → no file / 40 mm / Center), but
  since Feature 29 only `file_name` is live: `width_mm`/`alignment` stay
  serialized and validated yet **render-dead** (the editor never writes them;
  no setlist path calls `save_artist` for geometry). Width/alignment always
  come from `setlist.logo`, so setlists of one artist size the same image
  independently; new setlists start at 40 mm / Center. First-startup
  migration (guarded once by the `stagesheet.logoGeometryMigrated`
  localStorage key, which also records failed ids for targeted retries — no
  schema/model marker, schema bump, or status message): a live artist's
  clamped width/alignment is copied via `save_setlist` into each logo-less
  setlist of that artist still at exactly 40 mm / Center; while the key
  exists on that device, new/reset 40/Center setlists keep their value. A
  pre-upgrade setlist deliberately left at 40/Center adopts the artist size
  once — accepted, then stable.

- `Song.artist` stays the display snapshot and legacy free-text field.
  `Song.artist_id` (Feature 14) carries the artist record reference and
  `#[serde(default)]` keeps old songs loading with `None`. Since Feature 20,
  `artist_id` is **mandatory on save**: a song with no `artist_id` fails
  `save_song` with `“<title>” has no artist — assign it before saving.`
  Records with `artist_id: None` still load, list, and restore — they are
  "unfiled", never a load error. Saving a song assigned
  to a record stores both the id and the record's current name in `artist`;
  renaming the artist never rewrites songs. Display resolution is frontend-only
  (`resolveArtistName` in `src/artists.ts`): live record name; else (only
  when `artist_id` is `None`) the `artist` text; else blank. A dangling id
  (record gone) resolves as **unfiled** for songs and setlists alike — no
  legacy-text fallback, blank display, Unfiled scope membership, and excluded
  from the landing assign offer (Feature 25 contract change).
- `Setlist.artist_id` (`#[serde(default)]`, old files load as `None`) is the
  setlist's **own artist A**. Since Feature 20 it is likewise **mandatory on
  save** (`save_setlist` fails an unfiled setlist with the same shaped
  message), while loading/listing/reading backups still accept `None`.
  A dangling id resolves as **unfiled** in the UI (Unfiled scope,
  `File under…` row, excluded from the landing assign offer); the backend
  still accepts `Some` on save. Assigning or clearing A is a normal setlist
  edit (dirty + persisted on save). Setlist duplication (Feature 13) copies
  the field.
- **Unfiled allowance** (Feature 20): `save_song` / `save_setlist` take an
  optional `allow_unfiled` argument (JS `allowUnfiled`, default `false`).
  With the flag, validation skips only the artist check — every other rule
  still applies. Exactly three paths use it: backup restore (re-saving stored
  records as-is), artist-deletion reference-nulling, and the `reorder_items`
  command re-saving an already-stored unfiled setlist. Everything else
  (editor saves, adds, duplication, backup's dirty-setlist auto-save)
  requires an artist. Setlist item snapshot songs never go through
  save-validation: only the setlist itself must be filed. Trust rule
  (Feature 25): `allow_unfiled` is a UX-convention trust, not a capability —
  any IPC caller can pass it; the backend narrows *what* is skipped (only the
  artist check), not *who* may call. The frontend passes it only on the three
  paths above.
- Setlist duplication (Feature 13) is frontend-only through `save_setlist`:
  fresh UUID + timestamps; `items` deep-copied (snapshot song ids kept);
  `venue`, `date`, logo config (file name shared, never copied —
  `remove_logo` keeps a file while any setlist/artist references it),
  `sheet_options`, `page_mode`, `target_runtime_secs`, `artist_id` copied. Titles `X` →
  `X (copy)` → `X (copy 2)`: source trimmed, existing suffix stripped, base
  re-trimmed, blank → `Untitled setlist`; candidates compared trimmed and
  case-insensitively over stored titles. A dirty editor saves first; save
  failure aborts leaving the source current. Success selects the clean copy
  (stays in scope via the copied artist). No sheet/layout change.
- **Split setlist (issue #3)** is the sibling frontend-only helper:
  `#split-setlist` beside Duplicate opens a boundary dialog
  (`aria-haspopup="dialog"`) labelled by item identity (`After song N:
  “Title”` / `After break: Label`) with keep/move counts; a break at the
  boundary stays with the first half. The dialog reads the draft first so
  Cancel/Escape never saves; after a choice a dirty editor saves first (failed
  save aborts) and a setlist with no live artist refuses before the dialog
  with a `File under…` status. The original keeps the first half and stays
  current/clean; the new second half gets a fresh UUID/timestamps, the same
  copied metadata as Duplication (logo file shared, never copied), and titles
  follow `X` → `X (split)` → `X (split 2)` with the same suffix stripping/
  case-insensitive uniqueness. The second half is saved first and removed
  best-effort if saving the shortened original fails (cleanup success reports
  `No split changes were saved`; cleanup failure adds the saved orphan to the
  cache/picker immediately and tells the user to find it in its artist’s
  setlist picker and delete it). No model/IPC/schema change; shared logo
  deletion safety and
  the propagation/export locks apply (Split is disabled/refused like
  Duplicate).

- **Date-grouped setlist picker (#30)**: the header `#setlist-select` stays a
  native select, grouped by month with localized labels and chronological
  group order (`<optgroup>`) within the active scope: current/future months
  first (soonest first, dates ascending), then `Undated` by title, then past
  months most-recent first (dates descending), title/id tie-breaks. Malformed
  or missing dates land in `Undated`; an empty scope's blank draft stays a
  plain option. An out-of-scope current setlist stays selectable in its
  month/Undated group; editing the current date re-groups it. No model/storage
  change.
- **Reverse song lookup (#29)**: library rows derive setlist membership from
  the saved cache by `Song.id` only (unsaved draft excluded); the history line
  is a dialog trigger (`in N setlists · last setlist …`; songs with none show
  a muted non-interactive `Not in any setlist` line) listing titles with
  dates, `Current` for the open setlist, and the resolved artist or `Unfiled`
  only when it differs from the active scope. Choosing loads through the
  shared picker loader (propagation/capture guards, dirty-discard confirm,
  out-of-scope current kept selectable); loading a cross-scope setlist keeps
  the active scope, and adding library songs to an out-of-scope setlist is
  refused until the matching scope is selected. No model/storage/IPC change.
- **Paste bulk add (#23)**: titles-only paste in the library pane (one title
  per line) with a new/already-in-scope preview before writing; writes go
  through the existing `save_song` payload (active scope artist, never
  `allowUnfiled`), per-title failures continue and report, and the batch is
  exclusive (library actions and scope switches refuse while `pasteBusy`).
  Unfiled scope refuses with a reason (no artist picker in v1). No model/IPC
  change.
- **Opt-in song propagation (Feature 28)**: the library is canonical;
  setlist items are gig snapshots (capo, shortened version, key may diverge
  on purpose) — no silent sync, global/per-song toggle, or "don't ask
  again".
  - Triggers: library→setlist only after a successful library save;
    setlist→library only from an explicit setlist Save (`#save-setlist` or
    the setlist Ctrl/Cmd+S path) after the saved-runtime status. Field blur,
    Print, Duplicate, Back up, File under…, and auto-saves never offer.
  - Matching: `Song.id` equality only (no title/artist-text fallback;
    duplicated snapshots keep ids and match by design). Both directions
    require the active artist scope (`resolveArtistForSong()` /
    `songInScope()`) and a filed library song (`findArtistById` resolves its
    `artist_id`) — Unfiled, other-artist, legacy-text, unfiled, and dangling
    records never offer.
  - Setlist→library compares only `title`, `bpm`, `key`, `tuning`, `capo`,
    `duration_secs`, and `notes` against the pre-save item (or the library
    song for a new setlist/item), ignores artist text/`artist_id`, and
    copies only effective changed fields onto the filed library song while
    preserving its `artist` snapshot and `artist_id`; its dialog body uses
    neutral "library copy is different" wording. One modal per changed song,
    sequentially.
  - Library→setlist targets are in-scope saved setlists with differing
    snapshots; a dirty target (only `current`) is skipped and reported,
    never auto-saved; a clean `current` is included.
  - Dialog (`showChoiceDialog`): safe-default (`role="dialog"`,
    `aria-modal="true"`, exactly two always-enabled buttons, header/main and
    a visible landing overlay inert, initial focus on **Keep**; Enter/Escape
    keep unless the user explicitly Tabbed to Update — Escape always keeps —
    Tab trapped between the buttons). A pending dialog counts as unsaved
    work for `beforeunload`.
  - Writes/locks: library→setlist accept writes each clean target via
    `save_setlist` with matching snapshots replaced by `{ ...saved }`,
    re-reading each target's cache version first (`Skipped …: changed while
    updating.`); setlist→library writes only changed fields via `save_song`.
    Propagation writes never pass `allowUnfiled`. Accepted batches hold
    `propagationBusy` (`syncCaptureLock`, `itemList` inert, print/export
    unavailable; save/delete/duplicate/New/scope/print/export/File
    under…/library/backup guards refuse with `Updating setlist copies —
    wait for it to finish.`). Accept re-renders the preview.

- The artist list is frontend-sorted by name. Counts use resolved identity:
  id-backed songs count for their record, legacy-text songs count for a
  same-named record until adopted, and unmatched text stays uncounted. Search
  and sort-by-artist use the same resolved display name.
  `libraryArtistBucket()` in `src/artists.ts` still shares that identity for
  the Artists-section counts, and Unfiled membership resolves through
  `resolveArtistForSong()` directly — but the Feature 15 library Artist select
  itself is retired (Feature 20 scopes the whole workspace instead).
- **Artist scope (Feature 20)**: session-only `activeArtistId` (never
  persisted, backed up, or dirty). The header **Artist** picker is the scope
  switcher: artist entries plus `Unfiled (N)` plus `Choose artist…`;
  switching follows the setlist-switch dirty guard. The library shows only
  the active artist's songs (`resolveArtistForSong()` identity: id-backed
  plus same-named legacy text), combined with search, Has-tuning, and sort;
  the badge counts the scope, totals live on the landing page. Add
  auto-assigns the active artist (no dropdown in an artist scope). The
  inline library editor's Artist dropdown works in every scope: an artist
  scope lists live artists (no `No artist`/legacy keep-text choice) and saving
  goes through the normal `save_song` path (mandatory `artist_id`, name
  snapshot updated). A legacy same-named row starts on the active scope artist
  and adopts it on save unless changed; only a real artist change moves the
  song to another scope (scope counts/list and the `Unfiled (N)` picker label
  refresh; adopted rows stay `Updated`). The Unfiled scope retains
  `No artist`/`Keep text` choices and files songs under a picked artist.
  Moving never rewrites setlist item snapshots and Feature 28 offers stay
  in-scope/filed-only (moving out of scope offers nothing). New setlists pre-assign the active artist; **New** creates
  an empty setlist in one click, while the adjacent **Templates** button
  opens a break-only starter dialog (45-minute set: `Break` 5 min; two sets
  with an intermission: `Intermission` 15 min; three wedding sets: `Dinner`
  30 min + `Break` 15 min — labels/durations only, editable, never songs, a
  title, a target runtime, or a persisted template field; cancel/Escape
  creates nothing); both are unavailable in the Unfiled scope
  (activatable `aria-disabled` with an adjacent hint and empty-state CTA, so
  attempted activation announces the next step). Each unfiled setlist gets a
  `File under…` select that files it
  through the normal save path; saving an unfiled setlist from the editor
  fails with the unfiled message until filed. The Feature 15 select,
  Feature 16 lock chrome, and per-setlist editor Artist select are retired;
  the summary keeps `· N not by <artist>` without the `· <A>` suffix. A
  dangling setlist artist id resolves as unfiled in the UI. The width slider
  and alignment radios edit the setlist draft's own geometry in every scope
  (Feature 29), never the artist record.
- **Landing page** (`#landing-overlay`, chrome only — never sheet markup or
  print CSS): shown on startup whenever no artist is selected for the
  session, and reopened via `Choose artist…`. No artists yet → create first
  (name + logo upload/remove/preview + form validation). Artists exist →
  selection list with logo thumbnails and resolved song/setlist counts,
  per-row **Edit** (same inline name/logo form, stored artist geometry
  preserved untouched) and **Delete** (same confirm/guards), a New-artist
  affordance, and an Unfiled entry when unfiled records exist. After
  entering an artist, truly unfiled records (null `artist_id` with no
  resolved artist — dangling ids excluded) are offered once per entry for
  assignment (`save_*` loops with per-record status); declining keeps them
  Unfiled. While visible, the overlay marks header and workspace `inert`;
  Escape closes a reopened landing page (an open artist-edit draft cancels
  first without closing) and focus returns to the scope switcher; Tab wraps
  inside the card at both edges. 44px
  targets, labels, keyboard focus, and dialog/menu/select aria throughout.
- **Confirmations (issue #41)**: every confirm-gated action — dirty-discard
  (`confirmDiscard`, incl. the setlist picker, New/Templates, scope-switch, and
  landing scope-entry guards), setlist delete/discard, library song remove,
  artist delete, backup restore, and the unfiled-assignment offer — uses the
  custom modal dialog pattern via `showConfirmDialog` on the
  `showChoiceDialog` machinery (`role="dialog"`, `aria-modal`, inert
  background incl. a visible landing overlay, focus trapped, initial focus on
  the safe **Cancel**, Escape/Enter-on-Cancel = cancel, focus restored to the
  originating control on close). Never native `window.confirm`: its
  focus/announcement behaviour is unverified and inconsistent across desktop
  webviews. Message copy stays verbatim (counts and consequences included);
  the confirm button carries the per-site destructive label. Persisted
  setlist delete reads `Delete “<title>”? You can undo this from the status
  line right after.` for an undoable (filed/dangling) snapshot; unfiled
  persisted deletes read `… This cannot be undone.` and offer no Undo.

- `Setlist.sheet_options` carries a field-level `#[serde(default)]`; the
  `SheetOptions` struct carries a **container-level** `#[serde(default)]` and a
  manual `Default` with every field `true`. So a missing field, a partial
  object, and a pre-feature file all render every optional block. Never add
  field-level bool defaults inside `SheetOptions`: an absent bool would silently
  mean `false`.
- `Setlist.page_mode` carries a field-level `#[serde(default)]`. `PageMode`
  serializes by variant name (`"Single"` / `"Multiple"`), and `Single` is the
  `Default`, so pre-Feature-5 files keep the single-A4 cap they were saved with.
  Unknown or differently-cased values are rejected, not coerced.
- `Setlist.target_runtime_secs` carries a field-level `#[serde(default)]`:
  missing in old files and backups loads as `None` (no target). `Some(v)`
  requires `1 <= v <= 36000` in `Setlist::validate` (save-only, like breaks),
  so out-of-range legacy values load but fail the next save. Editor chrome only —
  the sheet, print, and export never show it. The saved-runtime status uses the
  Rust `setlist_duration` total; the editor summary (and therefore the
  under/over comparison) mirrors the same sum in TS (`setlistDurationSecs`,
  breaks included).
- `Song.tuning`, `Song.capo`, and `Break.label` are trimmed in both directions;
  whitespace-only values serialize as `null` and deserialize as `None`, so
  pre-feature files stay equal to new ones. `Song.capo` is free-text like
  tuning (no key transposition or computed sounding key; display adds a
  `Capo ` prefix via `formatCapo()` unless the text already starts with `Capo`
  as a word or before a digit). Comments (`Song.notes`,
  `Break.note`) are labeled "Comment" in the UI, trimmed there and counted after
  trim, but not rewritten by serde; both are bounded at 140 chars on save.
- Validation runs **on save only** (`Setlist::validate`), never during
  deserialization — old files load, their next save fails with a clear
  message, no silent truncation (lengths counted after trim):
  `Song::validate()` — title non-empty, `tuning` ≤ 24 chars, `capo` ≤ 24 chars,
  `notes` (song "Comment") ≤ 140; `Artist::validate()` — name non-empty after trim
  plus the shared `LogoConfig` rules; `Setlist::validate()` — title
  non-empty, logo width 10..=80 mm + plain file name, `target_runtime_secs`
  in `1..=36000` when set, every item validated;
  `SetlistItem::validate()` — songs delegate to `Song::validate()`, breaks
  require `duration_secs` ∈ `0..=36000`, `label` ≤ 24, `note` (break
  "Comment") ≤ 140. Oversized legacy break values load but fail save.

- `Setlist.logo` accepts the legacy key `logo_config`; missing timestamps default to
  `Utc::now`.
- TS mirror (`types.ts`): `SheetOptions` / `DEFAULT_SHEET_OPTIONS` /
  `withSheetDefaults()` and `PageMode` / `DEFAULT_PAGE_MODE` /
  `withPageModeDefaults()` normalize missing fields to visible / `"Single"`;
  run setlists through the helpers on load/clone. `normalizeArtistId()` maps
  missing/blank `artist_id` → `null` on load, adoption, cloning, saving, and
  restore. `normalizeTargetRuntimeSecs()` maps a missing target → `null` on
  the same paths (present values pass through; Rust bounds them on save).
  `src/artists.ts` holds `resolveArtistName()` (display/search/
  sort), `resolveArtistForSong()` (counts, scope identity, Unfiled bucket),
  and `resolveSetlistLogo()` (own file → artist file → none, geometry always
  `setlist.logo`; preview/print/export). `BreakItem.duration_secs` is the
  only written break length; `withBreakDefaults()`/`normalizeSetlistItems()`
  convert legacy `duration_mins` (× 60, seconds preferred) on restore and
  adoption — never persisted. `formatBreakDuration()` in `format.ts` is the
  shared display helper (`11 sec` / `10 min` / `1 min 5 sec`); totals use
  `formatRuntime()`.

- Unknown legacy fields are ignored, so the first-draft schema still loads.

## Storage

```text
<app_data_dir>/stagesheet/
├── songs.json            # Vec<Song>
├── artists.json          # Vec<Artist>
├── setlists/<uuid>.json  # Setlist
└── logos/<uuid>.<ext>    # PNG / JPEG / SVG, max 5 MiB
```

- Writes: JSON records and imported logos go through temp file + `sync_all()`
  + atomic rename (replaces existing files on Unix and Windows), serialized by
  a tokio mutex; failure removes the temp file. On Unix the parent directory is
  fsynced after rename (directory-sync errors propagate); Windows has no
  directory-fsync equivalent, a documented no-op.
- Logo file names are plain names (no separators, `..`, drive letters, or `:`).
- Setlist and artist logos share `logos/` and the same `import_logo` path.
  `remove_logo` deletes a file only when no setlist or artist record references
  it (checked under the write mutex; missing files are success). Setlist/artist
  deletion only schedules `remove_logo`, so an interrupted delete never breaks a
  still-referenced logo. An undoable setlist delete (issue #53) defers that
  call: the file name rides in the session entry, a consumed undo drops it
  without calling `remove_logo`, and expiry (scope switch/entry, completed
  restore) runs it best-effort — the backend reference check above remains
  the authority at expiry.
- Content sniffing decides the stored extension (never trust client MIME).
  `import_logo` decodes PNG/JPEG (invalid bodies rejected) and downscales the
  longest edge past `MAX_LOGO_DIMENSION` (1024 px) preserving aspect ratio
  (small rasters untouched, JPEG re-encoded at quality 85, SVG stored
  byte-for-byte and vector); the 5 MiB cap is checked before and after.

- Capability: `$APPDATA/stagesheet/**` for the frontend `fs` plugin (the dialog
  save/open integration extends it to the one selected file);
  `opener:allow-open-path` is scoped to `$HOME/**`, `$TEMP/**`, and the app-data
  folder; no shell or network permissions.

## IPC surface

`list_songs`, `save_song`, `delete_song`, `list_artists`, `save_artist`,
`delete_artist`, `list_setlists`, `get_setlist`, `save_setlist`,
`delete_setlist`, `reorder_items`, `setlist_duration`, `import_logo`,
`remove_logo`, `render_vector_pdf`.

`delete_artist` removes only the artist record; the frontend nulls referencing
song/setlist ids through `save_song`/`save_setlist` loops with `allowUnfiled`
and reports per-record failures. Its confirm names the consequence:
`Delete artist “<name>”? N songs and M setlists will become unfiled.` The backend
deliberately has no bulk import or cascade command. Artist-delete undo
(session-only, on the slice 1 undo stack) snapshots the artist and every
referencing record before nulling, then restores `save_artist` first and
re-files each record through the normal `save_*` path (no fourth
`allow_unfiled`) only while its persisted version still matches the expected
post-delete version; the artist logo removal is deferred to expiry, the
delete's own scope fallback does not expire the entry, and undo never
recreates a Feature 30 pending-logo-pin retry.

JS argument keys are camelCase (`setlistId`, `fileName`, `allowUnfiled`,
`logoBytes`, `logoFileName`); model fields are snake_case.

`render_vector_pdf(setlist, logo_bytes, logo_file_name)` (issue #54) is the
opt-in vector export: it takes a setlist snapshot plus the resolved stored
logo bytes (or nulls) and returns PDF bytes. It reads and writes no storage;
the setlist passes the same serde contract as every other command, and the
logo bytes are untrusted (capped at 5 MiB, content-sniffed, decoded and
grayscaled in Rust — see "Export").

## Sheet markup and CSS

- `<div id="setlist-sheet">` contains a `<table class="sheet-table">`.
- Columns are built from `Setlist.sheet_options`: `#` and `Song` always exist;
  `Key`, `Tuning`, `BPM`, and `Duration` each render only while their toggle is on.
  `Tuning` additionally requires at least one song in the setlist to have tuning
  or capo set (`setlistShowsTuningColumn()`, shared with TXT export); its cells
  stack tuning and capo as block lines (`.tuning-line`: `Drop D`, then `Capo 2`,
  or `Capo 2` alone — no separate capo column or preset), while
  `songTuningText()` joins them with ` · ` for TXT export.
  The editor labels the tempo toggle **"Tempo (BPM)"**; the sheet keeps the
  compact `BPM` heading.
- The table carries a width preset named for its visible column combination,
  never the count: `.cols-2` (index/song, 8/92);
  `.cols-3-key|tuning|bpm` (7/83/10) and `.cols-3-time` (7/75/18);
  `.cols-4-key-tuning|key-bpm|tuning-bpm` (7/73/10/10),
  `.cols-4-key-time|tuning-time|bpm-time` (7/65/10/18);
  `.cols-5` (any three info columns incl. Duration, 7/55/10/10/18);
  `.cols-5-no-time` (key+tuning+bpm, 7/63/10/10/10); and `.cols-5-tuning`
  (all four info columns, 6/50/9/10/9/16). Every preset sums to 100%. The
  `<colgroup>` is the only width source — never add `th` width rules — and the
  numeric header/body cells share right alignment and 1.5 mm horizontal padding.
- The brand logo resolves **only its file**: setlist own → artist → none
  (`resolveSetlistLogo()`, the single helper for preview, print, and export),
  always paired with `setlist.logo.width_mm` / `alignment` (Feature 29). The
  width slider and alignment radios therefore edit the setlist draft in every
  case (`input`/`change` clamp width to 10–80, `markDirty()`,
  `renderSheet()`); the no-logo case pre-sizes the next own logo, and the
  controls stay enabled whenever a draft is open (only the export capture
  temporarily disables/reverts them via `renderLogoControls()`). Uploading an
  own logo keeps the current geometry (no adoption step); removing it resolves
  to the artist image at that same size; only the draft's file name changes
  (dirty + normal Save, no hidden or cross-record write). Showing line
  (`role="note"`, never live; adjust only names):
  `Setlist logo — size applies to this setlist only.` /
  `“<Name>” logo (from the artist) — size applies to this setlist only.` /
  `No logo yet — add an image above, or add one to “<Name>” and it will appear here.` /
  `No logo yet — add an image above.`
  (no live artist, dangling id, or Unfiled).

- **Resolve-vs-pin artist logos (Feature 30)**: the artist image is **live**
  for every setlist without its own `logo.file_name`. *Affected* = persisted
  setlists with that `artist_id`, own file null before the save, and a
  non-null pre-save artist file. Own-logo, other-artist, Unfiled/dangling
  setlists, and addition (`None` → image) are never counted, offered, or
  written.
  - Dialog (outcome framing, via `showChoiceDialog`):
    heading `Keep the old logo on N setlists?`; body states followers now show the new image or
    `No logo yet`; confirm is `Use new logo` / `Leave them without a logo`
    (singular `Leave it without a logo`), resolving true only for that
    explicit confirm. **Follow** performs zero `save_setlist` writes
    (followers resolve the new file/none automatically). **Keep** pins the
    old file as each target's own logo through one `save_setlist` per target,
    preserving `width_mm`/`alignment`. A clean `current` may be pinned; a
    dirty `current` at no own logo is pinned in its draft only (`markDirty()`,
    reported save-to-apply, never auto-saved); a dirty `current` with a
    different own logo is skipped.
  - Retention/retry: the old file is deleted only on a fully successful Keep
    batch (≥1 pin, no skips, draft-pin, or failures) or with no affected
    targets; it is retained on any skip, draft-pin, or failure. A blocked,
    late-blocked, or failed offer stores a
    `{ artistId, oldFileName, targetIds }` record (one per artist) in
    device-local `localStorage` (`stagesheet.pendingLogoPin`, hard rule 4 —
    never user data or backup content; status names the kept image + Edit
    retry); opening Edit re-offers through the normal finish path for recorded
    targets still following the artist, clearing the record first and
    re-storing on blocked/failed retry. A new committed logo change,
    successful Follow/Keep, artist deletion, or restore/adopted cache clears
    it (memory and local storage); a restart restores the retries from the
    local records (the files are retained throughout; a record for a deleted
    artist drops on startup); `hasUnsavedWork` counts pending records.
  - Guards: accepted pins hold `propagationBusy`/`syncPropagationLock(true)`,
    show `Restoring the old image on N setlists…`, keep a visible landing
    overlay inert, and refuse closeLanding/scope entry+switch/backup/restore/
    save/delete/duplicate/New/print/export/File under…/library actions. Each
    target is re-read before its write (`Skipped …: changed while
    updating.`). Offers defer (titled status: artist saved here only, old
    image kept, open Edit to retry) during export, backup/restore,
    artist-deleting, `propagationBusy`, `choiceDialogOpen`, landing/artist/
    logo busy states, and in-flight library writes — the triggering
    `artistBusy` save is allowed; an Edit retry (no triggering save) defers
    on any `artistBusy`/library write. The setlist side stays silent-local:
    upload/Remove changes only the draft's `logo.file_name` + normal Save.
  - **Reset to artist logo**: native-disabled unless the setlist has an own
    file, the live artist has a different file, and no export/propagation/
    logo-import lock is active. Clears only the draft's own `file_name`
    (geometry survives), queues it in `pendingLogoRemovals`, stops a local
    upload preview from winning, re-renders, and awaits
    `refreshLogoIfChanged()` before `Artist logo restored — save to apply.`;
    `setlistLogoBusy` disables/refuses Remove/Reset during an import.
    Success disables itself (native-disabled is never focusable), so focus
    moves to `#logo-file`. The no-artist-logo hint is
    `No artist logo — add one to “<Name>”, then use Reset to show it here.`
    No per-setlist picker,
    "don't ask again", cross-artist propagation, geometry change, or logo
    bytes in backups.

- **Logo preview lifecycle (Feature 27)**: scope entry and startup
  (`enterScope`, `switchScope`, `init`), New, Delete/Discard, restore, and
  the `File under…`/reselect path await `loadLogoForCurrent()` whenever the
  backend is available — including dirty blank drafts pre-assigned to an
  artist, which show the artist image at the setlist's own geometry.
  `enterScope` resolves the logo before hiding the landing overlay under an
  `enteringScope` lock (`aria-busy`, disabled landing controls, guards against
  re-entry/edit/delete/close/backup/restore/create/switch) so the
  create→enter transition does not flash the placeholder. Stored-logo load
  failures are remembered in `logoPreviewError` and `setStatus()` appends that
  warning with error kind to every later non-error status until a successful
  load/no-logo/clear/local preview, so downstream outcomes never hide it.
  A never-persisted untouched blank draft (including no in-flight logo
  import/local preview/pending removal) skips the discard/`beforeunload`/blank
  Discard prompt (`isPristineBlankDraft()`); any edit still prompts. Lazy and
  warmed artist thumbnails re-check the warm cache, revoke duplicate blob
  URLs, and discard reads invalidated by `pruneArtistThumbUrl()`. Artist
  create warms the saved `file_name` thumbnail blob URL before entering the
  scope; Edit saves prune the replaced/removed thumbnail, warm the saved
  one, recompute the showing line, and await `refreshLogoIfChanged()`
  before reporting success. `refreshLogoIfChanged()` reads the replacement
  file before revoking the displayed blob URL (own-logo removal falls back
  to the artist image and an artist swap never flashes the placeholder); a
  local upload preview wins until an explicit Remove/Reset stops it, stale
  loads are cancelled by `logoRequestId`, and export still uses
  `storedLogoDataUrl()`.

- `<thead>` (logo/title/venue/date header + column labels) and `<tfoot>`
  (footer) are `table-header-group` / `table-footer-group`. Chromium-class
  engines are expected to repeat them on every printed page; WebKitGTK's
  print path does not (WebKit bug 17205 — see the Feature 5 engine note in
  `docs/plans/upcoming-features.md`). Multiple mode never depends on that:
  `src/pages.ts` clones the brand header and footer into each `#sheet-pages
  .sheet-page` frame.
- Rows keep `.song-row` / `.break-row` and `break-inside: avoid`. The printed
  song cell is the title plus, when `show_comment` is on, the song comment
  (blank comment emits no element). **The sheet never prints an artist
  name**; `Song.artist` / `artist_id` stay library/editor data and never
  enter sheet markup. The setlist item editor's Artist field carries the
  visible hint `Not printed on the sheet — put on-paper notes in Comment.`
  (`.item-field-hint`); legacy mixed-artist attribution stays editor-only
  (item labels plus the summary mismatch count) with no sheet change.
  Break rows render `[label] · [duration] · [comment]`
  in one full-width dashed cell: duration always shown, label (default
  `Break`, bold/uppercase) and comment gated by `show_comment`; no separate
  label toggle. Text lookups live in `songCommentText` / `breakLabelText` /
  `breakCommentText` (`sheet.ts`); break lengths render via
  `formatBreakDuration()` so preview, print, export, and editor meta agree;
  totals keep `formatRuntime()`.

- Typography targets: title 22–26pt bold, meta 11–12pt, song rows 12–14pt, tabular
  figures for numbers/BPM/key.
- `Setlist.page_mode` drives one class: JS toggles `#setlist-sheet.multipage`
  from the setlist, and both stylesheets key off it. `Single` (default) keeps
  the `--sheet-fit` auto-fit cap: the zoom is applied to `.sheet-table` inside
  the fixed A4 sheet box, measured from the painted table height and clamped to
  50–100%, so the preview label matches the applied zoom. Zooming the sheet box
  itself cannot un-clip content (the clip boundary scales with it) — keep the
  zoom on the table. `Multiple` skips the fit, sets `--sheet-fit: 1`, and lifts
  the page cap with `height: auto; max-height: none; overflow: visible` in both
  stylesheets. Never toggle per-mode layout inline; the class is the contract.
- **Multiple mode is a frame stack.** The tall `#setlist-sheet` stays in
  the DOM as the measurement/export source but is hidden on screen and in
  print. `renderSheetPages` (`src/pages.ts`) measures rows at
  `--sheet-scale: 1`, groups whole rows under `271 mm − header − footer`,
  and renders one `.sheet-page` per page into `#sheet-pages`, each cloning
  the `<colgroup>`, brand header (logo `<img>`, title, venue/date, column
  labels), and footer (pinned to the frame bottom; export composites it
  there too). The label reports the actual frame count. `Single` never
  renders frames.

- Screen preview is a real A4 box scaled with `--sheet-scale`; in multiple mode
  the frames are stacked with an 8 mm gap and scaled as one stack. Print resets
  the transform, hides the tall sheet, and prints one frame per page
  (`break-after: page`), with `@page` owning the margins. WebKitGTK lays print
  out at GTK's page-setup scale rather than the CSS scale, so `main.ts` marks
  that engine (`html.webkitgtk`) and `print.css` normalizes the frame stack with
  `zoom: 0.885`; other engines print the frames 1:1.
- The single-page fit hint warns below ~70% auto-fit and points at multiple
  pages. It mirrors the applied table zoom measured from the painted table
  height relative to `--sheet-scale` (the preview transform must be divided out,
  or the required fit changes with the window width and the overfull warning
  never fires). The 70% nudge and 50% floor are Single-mode only.
- `#setlist-sheet` and `.sheet-page` must stay `background: #fff; color: #000`
  on screen and print.
- Logos are forced to grayscale in print, regardless of the preview toggle. The
  frame header reuses the same `<img src>` logo path; never inline SVG.

## Export (PDF / PNG)

- Export lives in `src/exporter.ts`: a **300 dpi raster** of the full
  natural-height sheet (lower effective dpi only when a sheet exceeds
  WebKit's canvas-height limit), never the preview's fitted box or
  `--sheet-fit`. Prep temporarily applies `.multipage`, removes the preview
  transform, swaps in the export-only data-URL logo, removes `<colgroup>`,
  inserts a hidden zero-height first row carrying the measured column widths
  (WebKitGTK reports cloned `<col>` widths as `0px`), and restores the DOM
  afterwards.

- Blob URLs must not reach the raster: the production `connect-src` blocks their
  fetch and WebKitGTK was unreliable even when allowed. `storedLogoDataUrl()` in
  `logo.ts` base64-encodes the same scoped `readFile` bytes; the live preview
  keeps blob URLs. Never widen the CSP or the fs capability for export. The
  exporter receives the resolved logo file plus the setlist's geometry, so the
  export data-URL, printed width, and alignment match the preview; its
  raster/grayscale logic is unchanged.
- Warm up the raster pipeline once per session with a throwaway `toCanvas`; the
  first WebKitGTK capture can drop the logo even when the live `<img>` is
  complete. Export always forces the logo to grayscale, regardless of the
  preview toggle, and stays strictly black on white.
- PDF: `jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress:
  true })`, header + slice + footer images per page plus a vector page number. Slices cut at A4 height minus the captured
  header/footer and snap to row tops. The header (brand + column labels) and
  footer are composited on every page because raw slices repeat neither and
  WebKitGTK's native print path does not repeat `thead`/`tfoot` (WebKit bug
  17205). `Page N / M` is stamped in the bottom margin.
- PNG: the same raster as one file; a short sheet is padded to A4
  (2480 × 3508 px, 300 dpi), a long sheet stays tall. Sheets whose natural
  height would exceed WebKit's canvas limit are downscaled proportionally
  (whole sheet, lower effective dpi) rather than clipped.
- Export renders the current editor state through the same `sheet.ts` path, so
  `page_mode` and `sheet_options` apply. Page `N / M` appears only in PDFs.
  Raster exported sheet text is bitmap (the vector exception is below);
  `window.print()` remains the text-sharp paper path.
  Multiple mode is still exported from the tall sheet (the frame stack is
  preview/print only): `src/pages.ts` groups rows under the same
  header/footer-adjusted 271 mm capacity the PDF compositor uses, so the frame
  count and the exported page count match. Never feed the framed preview to the
  exporter.
- TXT export (`buildSetlistText` in `exporter.ts`): plain-text running order
  from a draft snapshot (no forced save, no preflight), mirroring sheet
  visibility (column toggles, Tuning/capo rule, break label/comment gating,
  footer) via the sheet text helpers (`songTuningText`); no per-song artist.
  Markdown deferred.
- **Vector PDF (opt-in, issue #54)** — `exportVectorPdf` in `exporter.ts` +
  `render_vector_pdf` / `src-tauri/src/vector_pdf.rs` (typst 0.15.1,
  adapted from `spike/typst-pdf/`). The Export menu's `PDF (vector text)`
  item is the only entry point; the raster `PDF` stays the default and the
  raster/PNG/TXT paths are untouched. The frontend resolves the logo file
  (`resolveSetlistLogo`, own → artist → none, geometry from `setlist.logo`),
  reads its stored bytes (`storedLogoBytes`, never a blob URL) and sends
  setlist + bytes + file name; the command returns PDF bytes which the
  frontend writes through the same dialog-save/`fs.writeFile`/open-after
  flow. Rust caps the bytes at the 5 MiB logo limit before decoding,
  sniffs the format from the bytes (`image::guess_format`, never client
  MIME), rejects undecodable input, and grayscales raster logos to
  LumaAlpha PNG (alpha preserved, like CSS `grayscale()`). **SVG logos are
  refused** — the frontend refuses a resolved `.svg` file before any command
  call with a status directing to the raster PDF, and the backend likewise
  rejects SVG bytes (`SVG logos need the raster PDF export`). Text is
  selectable/tagged A4 with native repeated header/footer and `Page N / M`;
  rows never split. **Single-mode divergence:** vector export always
  paginates naturally like Multiple mode regardless of `page_mode` (no
  Single auto-fit scaling in this slice); the success status states this.
  Fonts are embedded Liberation Sans Regular/Bold/Italic/BoldItalic
  (`src-tauri/assets/fonts/`, SIL OFL 1.1 text alongside). The accepted cost
  is binary size: the typst stack grows the stripped release binary by
  roughly 40 MB (spike README evidence); raster remains the default so
  existing users see no behaviour change.
- Saving uses `dialog.save()` + `fs.writeFile` (the dialog extends the fs scope
  to the selected file) and optionally `opener.openPath()` for the "Open after
  export" checkbox. There is no silent-print API; direct print stays one-click
  `window.print()`.

## Backup / restore

- `src/backup.ts` writes and reads one versioned JSON envelope:

  ```json
  {
    "schema_version": 2,
    "exported_at": "2026-11-17T18:30:00.000Z",
    "artists": [ /* Artist */ ],
    "songs": [ /* Song */ ],
    "setlists": [ /* Setlist */ ],
    "logos": { /* plain stored file name -> base64 bytes */ }
  }
  ```

- Frontend-only by design: export builds the envelope from `list_artists` /
  `list_songs` / `list_setlists`, restore re-saves each record through
  `save_artist` / `save_song` / `save_setlist`. Rust validation, trim rules, and
  serde defaults stay the single authority; never add a bulk import command or
  write storage files directly from the frontend. Restore order is artists first,
  then songs, then setlists. Restore passes `allowUnfiled` so unfiled records
  round-trip as-is; a dirty editor's auto-save before backup still requires an
  artist.
- File access uses `dialog.save` / `dialog.open` plus the existing scoped `fs`
  plugin. The selected path is added to the fs scope for that operation only.
  Do not widen `$APPDATA/stagesheet/**`, add fs commands, or change the CSP for
  backup/restore.
- Version rules: `schema_version` is mandatory and must be a positive
  integer. Newer than `BACKUP_SCHEMA_VERSION` (currently 2) → rejected with
  an "update StageSheet" message; older versions go through
  `migrateEnvelope()` before the per-record normalizers. Bump
  `BACKUP_SCHEMA_VERSION` when the envelope payload shape changes beyond
  what the per-record normalizers can absorb: schema 2 adds the embedded
  `logos` map, while serialized `Song`/`Setlist` shape changes the
  normalizers absorb stayed schema 1 (the break-seconds rename: both
  payload shapes normalize to `duration_secs`, written seconds-only, legacy
  `duration_mins` × 60 on load/restore). Schema 1 files still restore, with
  `logos` migrated to `{}`. The `artists` array is additive in schema 1:
  pre-Feature-14 backups without it restore as an empty artist list
  (`normalizeArtist()` mirrors the Rust name trim/logo defaults);
  `song.artist_id` / `setlist.artist_id` normalize missing/blank → `null`;
  restore never requires the artist to exist (dangling ids stay loadable);
  an older build restoring such a file drops `Setlist.artist_id` (and
  `target_runtime_secs`) but keeps the setlist.

- Restore semantics: upsert by `id`; records with the same IDs are overwritten,
  nothing else is deleted. Structurally malformed records are skipped and
  reported; validation failures from `save_*` are reported per record. The UI
  confirms before writing and reloads all three caches (artists, songs,
  setlists) afterwards.
- Pre-restore safety snapshot (#53): after the overwrite confirm (and any
  dirty-discard confirm) and before the first embedded-logo import or record
  save, the adopted caches are captured as a schema-2 envelope with the same
  helpers and caps/reporting as Back up (`createBackupEnvelope` +
  `collectBackupLogos`); a dialog-scoped save is offered with a
  `…before-restore…` suggested name (`writePreparedBackup` in `backup.ts`),
  but cancelling or failing it never blocks the restore — the envelope is
  always held in memory for this session, with skipped snapshot logos named
  in the outcome. The snapshot is persisted state only (a discarded dirty
  draft is not preserved). A 44px **Undo restore** button beside `#status`
  (visible only while held, never focus-stealing) re-restores it through the
  same write phase (logo import/rename, artists → songs → setlists with
  `allowUnfiled`, per-record reporting, cache reload) and consumes the
  single slot; there is no redo, and a file-saved copy remains restorable
  through normal Restore any time. The slot is replaced by the next restore
  and cleared on use/restart, but not on scope entry/switch, and idle it is
  not unsaved work. Outcome copy states the upsert limits: records created
  after the snapshot under new ids are not deleted. A completed restore
  (including Undo restore) calls `clearSessionUndo()` after adoption, so
  Delete-undo deferred logo removals are reference-checked against the
  restored state.
- Guards: backup/restore refuse with a titled status (restore re-checks
  after reading the file) during an inline library song draft (including a
  failed/retry-pending one), a non-pristine landing artist-edit draft (edit
  mode, typed name, or staged logo) or landing create-form draft (typed name
  or staged logo) — resolve drafts via the landing screen (`Choose artist…`)
  — any in-flight library/artist write, and any artist/landing logo import.
  Back up locks library row actions, the Add submit, and landing management
  buttons while it reads the snapshot; Restore locks the same during its
  write phase and re-enables them on success or failure. `switchScope` /
  `enterScope` refuse while backing up or restoring (and vice versa), and
  backup/restore refuse while an export capture runs; export likewise locks
  item editing, meta inputs, and scope switching for the capture (working
  from a pre-capture snapshot).
- Artist delete guards: refuse while a library song write is in flight or an
  inline song draft is open (titled `Artist delete blocked — …` status) and
  disable library row actions during the reference-clearing loop. A logo
  import holds the artist Save until it finishes; entering/cancelling artist
  edit updates the landing row's `is-editing`/`aria-expanded` state
  immediately and returns focus to its Edit button.

- Logos are **embedded in schema 2**. Export collects the deduped plain
  `logo.file_name` values referenced by artists and setlists (sorted), reads
  each through the scoped stored-logo read in `logo.ts`, and stores base64
  bytes in `logos` — at most 5 MiB per file and 32 MiB decoded in total;
  missing/unreadable files and files over either cap are omitted and
  reported by name and reason, and the records keep their file names.
  Setlist `logo` (file name plus the per-setlist width/alignment) and artist
  `logo.file_name` (artist width/alignment stay serialized but render-dead)
  otherwise remain as in schema 1. Restore imports only embedded logos the
  parsed records actually reference — after confirmation, before any record
  is saved — through `import_logo`, so backend content sniffing, the 5 MiB
  cap, and raster downscaling apply; each artist/setlist reference is then
  rewritten to the returned stored name (the extension may change) before
  its `save_*` call. Parse drops embedded entries with non-plain names,
  non-strict base64, or over-cap sizes (sorted order decides the total-cap
  cut) and reports them; an import failure (e.g. corrupt image bytes) is
  likewise skipped and reported per file, keeping the original file name,
  which may still resolve on the same device. Schema 1 backups carry no
  embedded logos: same-device restores keep working, and on a new device
  the preview shows the logo placeholder until the logo is re-imported
  manually.

## Delivery and CI

Every change ships through a topic branch and pull request — never a direct
push to `main` except documented break-glass. `.github/workflows/ci.yml` runs
on every push to `main` and every pull request and exposes the required check
`Frontend build + Rust tests`: `npm ci`, cached Playwright Chromium install,
`npm test` (production build, test/config typecheck, Vitest units, Playwright
Chromium E2E), and `npm run test:rust`. `.github/workflows/auto-merge.yml`
enables squash auto-merge for same-repository PRs; GitHub merges only after
the required check passes (PR CI is the gate — merges via `GITHUB_TOKEN` may
not trigger a post-merge push run; the repository `delete_branch_on_merge`
setting removes the remote topic branch). Run the same Gates locally and
complete the tiered review round before opening the PR. Branch protection
trusts the repo-owned CI workflow and package scripts; if collaborators or
bots gain write access, require review/CODEOWNERS for `.github/workflows/**`.
The classic protection keeps admin break-glass available (`enforce_admins`
off; no required approvals so self-authored PRs can auto-merge).

## Tests that must stay green

- `cargo test` in `src-tauri`: model/serde round-trips (legacy first-draft
  migration, `duration_mins` × 60 conversion-on-save with oversized legacy
  values loading then failing save), save-only validation bounds (break
  `0..=36000` pass / `36001` fail, tuning/capo ≤ 24 chars, comments ≤ 140 after
  trim, song/setlist title trims, logo plain-name/traversal rejection),
  mandatory artist on save + the `allow_unfiled` acceptance path (other
  rules still enforced, item snapshots exempt, legacy unfiled loads,
  deletion-nulling, backup round trip incl. unfiled, stored-unfiled
  reorder), dangling artist ids, duration totals with breaks (second
  precision), reorder bounds, storage CRUD, reference-aware logo removal,
  raster downscaling past 1024 px with small/SVG logos untouched, vector PDF
  rendering (`%PDF` output, oversized/invalid/SVG logo rejection). (The
  model/storage tests live in the Tauri-free `stagesheet-core` crate:
  `cargo test -p stagesheet-core` in `src-tauri` needs no GUI libraries,
  while the full app `cargo test` still needs the `webkit2gtk-4.1` dev
  libraries for the `tauri` crate.)
- `npm run build`: TypeScript strict + Vite production bundle.
- `npm test`: build + test typecheck (`tsconfig.tests.json`) + Vitest units
  for `format.ts` + Playwright Chromium E2E against the production frontend.
  Degraded smoke (`tests/e2e/smoke.spec.ts`) checks sheet colors/A4 `@page`,
  break edit/up-down reorder/remove, and applied auto-fit; feature specs
  inject an in-memory fake Tauri IPC (`tests/e2e/support.ts`) covering
  picker month groups, capo/search/sheet lines, reverse lookup/scope guards,
  templates, split rollback/titles, artist moves/hint, and logo-warning/blank
  draft flows. Desktop storage/paper QA stays manual.
- Export fidelity is desktop-engine QA, not a unit test: a long setlist must
  produce A4 pages with a visible logo, repeated header/footer, row-safe
  slices, and page numbers; check the CSP console and the PDF with
  `pdfinfo`.
