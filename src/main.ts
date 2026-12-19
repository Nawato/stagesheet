import "./styles/app.css";
import "./styles/print.css";

import { api } from "./api";
import {
  findArtistById,
  resolveArtistForSong,
  resolveArtistName,
  resolveSetlistLogo,
} from "./artists";
import {
  backupFileName,
  collectBackupLogos,
  createBackupEnvelope,
  decodeBackupLogo,
  exportBackup,
  readBackupFile,
  referencedLogoFileNames,
  writePreparedBackup,
} from "./backup";
import type { BackupEnvelope } from "./backup";
import { byId, el } from "./dom";
import {
  durationInputValue,
  formatBreakDuration,
  formatCapo,
  formatDuration,
  formatGigDate,
  formatRuntime,
  parseDuration,
  setlistDurationSecs,
} from "./format";
import { exportSetlist, exportSetlistText, exportVectorPdf } from "./exporter";
import type { ExportFormat } from "./exporter";
import { storedLogoUrl } from "./logo";
import {
  clearPendingLogoPin,
  readPendingLogoPins,
  writePendingLogoPins,
} from "./pendingLogoPin";
import type { PendingArtistLogoPin } from "./pendingLogoPin";
import { A4_CONTENT_HEIGHT_PX, renderSheetPages } from "./pages";
import { renderSetlistSheet } from "./sheet";
import type {
  Artist,
  BreakItem,
  LogoAlignment,
  LogoConfig,
  PageMode,
  Setlist,
  SetlistItem,
  SheetOptions,
  Song,
} from "./types";
import {
  DEFAULT_LOGO_WIDTH_MM,
  DEFAULT_PAGE_MODE,
  DEFAULT_SHEET_OPTIONS,
  LOGO_MAX_WIDTH_MM,
  LOGO_MIN_WIDTH_MM,
  MAX_BREAK_LABEL_CHARS,
  MAX_BREAK_SECS,
  MAX_COMMENT_CHARS,
  MAX_TARGET_RUNTIME_SECS,
  normalizeArtistId,
  normalizeSetlistItems,
  normalizeTargetRuntimeSecs,
  withPageModeDefaults,
  withSheetDefaults,
} from "./types";

const MM_TO_PX = 96 / 25.4;
const A4_WIDTH_PX = 210 * MM_TO_PX;
const SHEET_FIT_MIN = 0.5;
const SHEET_FIT_STEP = 0.05;
/** Below this auto-fit percentage the printed type is too small for the stand. */
const LEGIBILITY_MIN_FIT = 0.7;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let songs: Song[] = [];
let artists: Artist[] = [];
let setlists: Setlist[] = [];
let current: Setlist | null = null;
let dirty = false;
let backendAvailable = true;
let logoSrc: string | null = null;
/** True while `logoSrc` is a local upload preview rather than a stored logo. */
let logoPreviewIsLocal = false;
/** Stored logo file currently shown by `logoSrc`; drives resolution refreshes. */
let loadedLogoFileName: string | null = null;
/** Latest stored-logo load failure; appended to non-error statuses until cleared. */
let logoPreviewError: string | null = null;
let logoRequestId = 0;
let statusTimer: number | undefined;
/** Library view controls. In-memory only: sorting/filtering never dirties a setlist. */
let songSort: SongSortKey = "title";
let tuningOnly = false;
/**
 * Active workspace scope (Feature 20): a live artist record id, `UNFILED_SCOPE`
 * for the Unfiled bucket, or `null` when no artist is selected and the landing
 * page owns the workspace. In-memory only: never persisted, never backed up,
 * never dirty.
 */
let activeArtistId: string | null = null;
/** True while the landing overlay owns the workspace. */
let landingVisible = false;
/**
 * Unfiled signatures already offered per artist id, so the landing-page
 * assign offer runs once per entry instead of nagging on every visit.
 */
const landingOffered = new Map<string, string>();
/** Landing-page create form: logo file staged for the next artist record. */
let landingLogoFile: string | null = null;
/** Logo files imported for the landing draft that no record references yet. */
const landingTransientLogos = new Set<string>();
/** True while the landing create request is in flight. */
let landingBusy = false;
/** True while a landing logo upload/import is in flight. */
let landingLogoBusy = false;
/** True while enterScope awaits the first preview logo before hiding landing. */
let enteringScope = false;
/**
 * Typed-but-unsubmitted name from the landing create form, stashed before
 * every card rebuild so management renders (edit start/cancel, delete, save)
 * never drop it. Restored by `buildLandingCreateForm`.
 */
let landingCreateNameDraft = "";
/** Shows the New-artist form on a landing page that already lists artists. */
let landingShowCreate = false;
/**
 * Inline library editor state. At most one row editor is open at a time;
 * opening another row discards the previous draft, because nothing reaches the
 * cache until Save. The draft survives library re-renders (search, sort, add,
 * duplicate, delete another row, `renderAll`) and is only cleared by Save,
 * Cancel, or hiding an idle edited row behind the active filter.
 */
let libraryEditor: LibraryEditorState | null = null;
/** True while the Add-to-library request is in flight. */
let addingSong = false;
/** True while a paste-to-library batch save is in flight. */
let pasteBusy = false;
/** New-title count of the preview currently shown (0 when none). */
let pasteNewCount = 0;
/** Pasted lines awaiting preview confirmation, filed under the reviewed scope. */
let pendingPaste: PasteReview | null = null;
/** Library writes (add/edit/duplicate/delete/artist reference cleanup) in flight. */
let libraryWritesInFlight = 0;
/** True while a backup/restore owns the library snapshot. */
let backingUp = false;
let restoring = false;
/**
 * Pre-restore safety snapshot (#53 slice 3): the persisted state captured
 * before the last restore's first write, held in memory for **Undo restore**.
 * Session-only, replaced by the next restore, consumed on use; deliberately
 * not cleared by scope entry/switch and never counted as unsaved work.
 */
interface RestoreSnapshot {
  envelope: BackupEnvelope;
  /** Current-state logos omitted during capture, with reasons. */
  skippedLogos: string[];
  /** Path when the user saved a file copy; null keeps it session-only. */
  savedPath: string | null;
  /** Save failure message, when the file offer failed (restore still ran). */
  saveFailed: string | null;
}
let restoreSnapshot: RestoreSnapshot | null = null;
/** Logo files to delete only after a setlist save succeeds. */
const pendingLogoRemovals = new Set<string>();
/** Frames currently rendered in multiple-page mode (the exact page count). */
let renderedPageCount = 0;
/** Applied Single-mode fit from the last fit-hint render; preflight reuses it. */
let appliedSheetFit = 1;
/** Whether the last fit-hint render was still overfull at the 50% floor. */
let appliedSheetOverfull = false;
/** True while a Feature 28 choice dialog owns the screen (unsaved-work guard). */
let choiceDialogOpen = false;
/** True while accepted propagation writes own the editor and its caches. */
let propagationBusy = false;
/** True while a session-undo attempt writes own the editor and its caches. */
let undoBusy = false;
/** Session-only delete-undo entries (issue #53), LIFO; never persisted. */
const sessionUndoStack: SessionUndoEntry[] = [];
/**
 * Artist-delete undo expiry carve-out (issue #53 slice 2): the delete's own
 * scope fallback (active scope -> Unfiled or landing) sets `activeArtistId`
 * directly, never through `enterScope`/`switchScope`, so it must not clear
 * the fresh undo entry (slice 1's `clearSessionUndo` hooks live at those
 * entry points). Slice 1 integration: if a clear hook ever lands in a render
 * path (`renderAll`/`ensureValidScope`), honor this one-shot flag by
 * consuming it and returning without clearing; `deleteArtist` resets it in
 * its `finally` once the entry is pushed, so a later user switch still
 * expires the entry.
 */
let preserveSessionUndoOnNextScopeClear = false;
/**
 * Feature 30 retry records, one per artist: a replaced/removed artist image
 * retained on disk after a blocked or partially failed Keep. Mirrored to
 * device-local storage via `pendingLogoPin.ts` (SKILL.md hard rule 4), so a
 * restart restores the Edit-time retries; the files are retained throughout.
 */
const pendingArtistLogoPins = new Map<string, PendingArtistLogoPin>();
/** True while a setlist logo import is in flight (blocks Remove/Reset). */
let setlistLogoBusy = false;

/** Artist form state: one shared form serves both New artist and inline edit. */
let artistFormState: ArtistFormState = createArtistFormState();
/** Object URL currently shown in the artist form preview. */
let artistLogoSrc: string | null = null;
let artistLogoRequestId = 0;
let artistLogoPreviewFailed = false;
/** True while an artist create/update/delete request is in flight. */
let artistBusy = false;
/** True while an artist logo upload/import is in flight. */
let artistLogoBusy = false;
/** True while deleteArtist clears song/setlist references. */
let artistDeleting = false;
/** Session cache of blob URLs for artist thumbnails, keyed by stored file name. */
const artistThumbUrls = new Map<string, string>();
/** Per-file generation bumped on prune so stale in-flight reads cannot re-cache. */
const artistThumbGenerations = new Map<string, number>();

/** Scope value selecting the Unfiled bucket (songs/setlists with no live artist). */
const UNFILED_SCOPE = "__unfiled__";
/** Picker value reopening the landing page without changing the scope. */
const LANDING_PICKER_VALUE = "__landing__";
/**
 * UI-level one-time guard for Feature 29's logo-geometry upgrade. This is not
 * part of the data model, storage, or backup envelope: it only records that
 * the legacy setlists have been checked once, so a setlist the user later
 * leaves at 40/Center is never migrated again.
 */
const LOGO_GEOMETRY_MIGRATION_KEY = "stagesheet.logoGeometryMigrated";

/** Select value marking the legacy free-text artist option in the library editor. */
const LEGACY_ARTIST_VALUE = "__legacy_artist__";

type StatusKind = "info" | "success" | "error" | "warning";

/** Outcome of one session-undo attempt; `pending` keeps the entry for a retry. */
interface SessionUndoAttempt {
  message: string;
  kind: StatusKind;
  pending: boolean;
}

/**
 * One session-only delete-undo entry (issue #53). `label` names the Undo
 * button (`Undo delete of “<title>”`); `deferredLogoFileNames` are removed
 * best-effort only when the entry expires unconsumed.
 */
interface SessionUndoEntry {
  label: string;
  deferredLogoFileNames: string[];
  attempt: () => Promise<SessionUndoAttempt>;
}

type SongSortKey = "title" | "artist" | "key" | "tuning";

/** Input-backed library editor fields; the artist picker is a select. */
type LibrarySongDraftField =
  | "title"
  | "key"
  | "tuning"
  | "capo"
  | "bpm"
  | "duration"
  | "notes";

/** Raw strings from the inline library editor; parsed only on Save. */
interface LibrarySongDraft {
  title: string;
  /** Selected artist record id, or "" for no artist. */
  artistId: string;
  /** Legacy free-text artist kept until the song is assigned to a record. */
  legacyArtist: string;
  /** True while the legacy option is the current selection. */
  keepLegacyArtist: boolean;
  key: string;
  tuning: string;
  capo: string;
  bpm: string;
  duration: string;
  notes: string;
}

interface LibraryEditorState {
  songId: string;
  draft: LibrarySongDraft;
  /** True while the upsert is in flight; fields and Save are disabled. */
  saving: boolean;
  /** True after a failed save until the draft is retried or explicitly discarded. */
  retryPending: boolean;
  /** Validation markers that must survive a library re-render. */
  invalidFields: Set<LibrarySongDraftField>;
  /** True when the active search/filter currently hides this row. */
  hiddenByFilter: boolean;
  /** Last focused field/button, kept across disabled states and re-renders. */
  focusMemory: LibraryEditorFocusTarget | null;
}

/** Focus and selection to restore after an unrelated library re-render. */
type LibraryEditorFocusTarget =
  | {
      kind: "input";
      songId: string;
      inputIndex: number;
      selectionStart: number | null;
      selectionEnd: number | null;
      selectionDirection: HTMLInputElement["selectionDirection"];
    }
  | {
      kind: "select";
      songId: string;
      selectIndex: number;
    }
  | {
      kind: "button";
      songId: string;
      action: "save" | "cancel";
    };

interface ArtistFormState {
  mode: "create" | "edit";
  artistId: string | null;
  name: string;
  logo: LogoConfig;
  /** Persisted logo before this draft started; kept when the draft is cancelled. */
  originalLogo: string | null;
  /** Files imported for this draft that are no longer its current logo. */
  transientLogos: Set<string>;
}

function createArtistFormState(): ArtistFormState {
  return {
    mode: "create",
    artistId: null,
    name: "",
    logo: {
      file_name: null,
      width_mm: DEFAULT_LOGO_WIDTH_MM,
      alignment: "Center",
    },
    originalLogo: null,
    transientLogos: new Set(),
  };
}

/** Deferred focus restore when an Add finishes while the editor is still busy. */
let pendingLibraryEditorFocus: LibraryEditorFocusTarget | null = null;

// ---------------------------------------------------------------------------
// Elements
// ---------------------------------------------------------------------------

const statusEl = byId<HTMLParagraphElement>("status");
const statusAlertEl = byId<HTMLParagraphElement>("status-alert");
const undoRestoreButton = byId<HTMLButtonElement>("undo-restore");
const undoDeleteButton = byId<HTMLButtonElement>("undo-delete");

const setlistArtistFilterSelect = byId<HTMLSelectElement>("setlist-artist-filter");
const setlistSelect = byId<HTMLSelectElement>("setlist-select");
const newSetlistButton = byId<HTMLButtonElement>("new-setlist");
const newSetlistTemplateButton = byId<HTMLButtonElement>("new-setlist-template");
const newSetlistHint = byId<HTMLSpanElement>("new-setlist-hint");
const saveSetlistButton = byId<HTMLButtonElement>("save-setlist");
const printButton = byId<HTMLButtonElement>("print-setlist");
const exportButton = byId<HTMLButtonElement>("export-setlist");
const exportMenu = byId<HTMLDivElement>("export-menu");
const exportMenuItems = Array.from(
  exportMenu.querySelectorAll<HTMLButtonElement>("button[data-export-format]"),
);
const exportOpenAfterInput = byId<HTMLInputElement>("export-open-after");
const deleteSetlistButton = byId<HTMLButtonElement>("delete-setlist");
const duplicateSetlistButton = byId<HTMLButtonElement>("duplicate-setlist");
const splitSetlistButton = byId<HTMLButtonElement>("split-setlist");

const songSearch = byId<HTMLInputElement>("song-search");
const songSortSelect = byId<HTMLSelectElement>("song-sort");
const songTuningOnlyInput = byId<HTMLInputElement>("song-tuning-only");
const songListEl = byId<HTMLUListElement>("song-list");
const songCountEl = byId<HTMLSpanElement>("song-count");
const songForm = byId<HTMLFormElement>("song-form");
const newSongArtistField = byId<HTMLDivElement>("new-song-artist-field");
const newSongTitle = byId<HTMLInputElement>("new-song-title");
const newSongTitleHint = byId<HTMLParagraphElement>("new-song-title-hint");
const newSongArtist = byId<HTMLSelectElement>("new-song-artist");
const newSongKey = byId<HTMLInputElement>("new-song-key");
const newSongTuning = byId<HTMLInputElement>("new-song-tuning");
const newSongCapo = byId<HTMLInputElement>("new-song-capo");
const newSongBpm = byId<HTMLInputElement>("new-song-bpm");
const newSongDuration = byId<HTMLInputElement>("new-song-duration");
const newSongNotes = byId<HTMLInputElement>("new-song-notes");
const addSongButton = songForm.querySelector<HTMLButtonElement>('button[type="submit"]');
const pasteForm = byId<HTMLFormElement>("paste-form");
const pasteTitles = byId<HTMLTextAreaElement>("paste-titles");
const pasteReviewButton = byId<HTMLButtonElement>("paste-review-button");
const pastePreview = byId<HTMLDivElement>("paste-preview");
const pasteSummary = byId<HTMLParagraphElement>("paste-summary");
const pasteNewWrap = byId<HTMLDivElement>("paste-new-wrap");
const pasteNewList = byId<HTMLUListElement>("paste-new-list");
const pasteExistingWrap = byId<HTMLDivElement>("paste-existing-wrap");
const pasteExistingList = byId<HTMLUListElement>("paste-existing-list");
const pasteConfirmButton = byId<HTMLButtonElement>("paste-confirm-button");
const pasteCancelButton = byId<HTMLButtonElement>("paste-cancel-button");

const titleInput = byId<HTMLInputElement>("setlist-title");
const venueInput = byId<HTMLInputElement>("setlist-venue");
const dateInput = byId<HTMLInputElement>("setlist-date");
const targetRuntimeInput = byId<HTMLInputElement>("setlist-target-runtime");
const setlistFileUnderRow = byId<HTMLDivElement>("setlist-fileunder");
const setlistFileUnderSelect = byId<HTMLSelectElement>("setlist-fileunder-select");
const setlistFileUnderNote = byId<HTMLParagraphElement>("setlist-fileunder-note");
const dirtyIndicator = byId<HTMLSpanElement>("dirty-indicator");
const setlistSummary = byId<HTMLParagraphElement>("setlist-summary");

const itemList = byId<HTMLOListElement>("item-list");
const emptyItems = byId<HTMLParagraphElement>("empty-items");
const addBreakButton = byId<HTMLButtonElement>("add-break");

const logoFileInput = byId<HTMLInputElement>("logo-file");
const logoRemoveButton = byId<HTMLButtonElement>("logo-remove");
const logoResetButton = byId<HTMLButtonElement>("logo-reset");
const logoResetHint = byId<HTMLParagraphElement>("logo-reset-hint");
const logoWidthInput = byId<HTMLInputElement>("logo-width");
const logoWidthOutput = byId<HTMLOutputElement>("logo-width-value");
const logoShowingEl = byId<HTMLParagraphElement>("logo-showing");
const alignmentRadios = Array.from(
  document.querySelectorAll<HTMLInputElement>('input[name="logo-alignment"]'),
);
const grayscaleLogoInput = byId<HTMLInputElement>("logo-grayscale");

const sheet = byId<HTMLDivElement>("setlist-sheet");
const sheetPages = byId<HTMLDivElement>("sheet-pages");
const sheetFrame = byId<HTMLDivElement>("sheet-frame");
const sheetScroll = byId<HTMLDivElement>("sheet-scroll");
const previewMeta = byId<HTMLParagraphElement>("preview-meta");

const landingOverlay = byId<HTMLDivElement>("landing-overlay");
const landingCard = byId<HTMLDivElement>("landing-card");

/** Editor "Pages" radios: Single (default) or Multiple. */
const pageModeRadios = Array.from(
  document.querySelectorAll<HTMLInputElement>('input[name="page-mode"]'),
);

/** Editor sheet column checkboxes, in display order. */
const sheetOptionInputs: Array<[keyof SheetOptions, HTMLInputElement]> = [
  ["show_key", byId<HTMLInputElement>("sheet-option-key")],
  ["show_tuning", byId<HTMLInputElement>("sheet-option-tuning")],
  ["show_tempo", byId<HTMLInputElement>("sheet-option-tempo")],
  ["show_duration", byId<HTMLInputElement>("sheet-option-duration")],
  ["show_comment", byId<HTMLInputElement>("sheet-option-comment")],
];

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function bindEvents(): void {
  newSetlistButton.addEventListener("click", () => {
    void startNewSetlist();
  });
  newSetlistTemplateButton.addEventListener("click", () => {
    void startNewSetlistFromTemplate();
  });
  saveSetlistButton.addEventListener("click", () => {
    void saveCurrent({ offerSongPropagation: true });
  });
  printButton.addEventListener("click", () => {
    void printCurrent();
  });
  exportButton.addEventListener("click", () => {
    if (exportMenu.hidden) {
      openExportMenu();
    } else {
      closeExportMenu();
    }
  });
  exportButton.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openExportMenu(event.key === "ArrowUp" ? "last" : "first");
    } else if (event.key === "Escape" && !exportMenu.hidden) {
      event.preventDefault();
      closeExportMenu();
    }
  });
  exportMenu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeExportMenu(true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusExportMenuItem(event.key === "ArrowUp" ? -1 : 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusExportMenuItem("first");
    } else if (event.key === "End") {
      event.preventDefault();
      focusExportMenuItem("last");
    } else if (event.key === "Tab") {
      closeExportMenu();
    }
  });
  for (const item of exportMenuItems) {
    item.addEventListener("click", () => {
      const format = item.dataset.exportFormat;
      if (format === "txt") {
        closeExportMenu();
        void exportTextCurrent();
      } else if (format === "pdf" || format === "png") {
        closeExportMenu();
        void exportCurrent(format);
      } else if (format === "pdf-vector") {
        closeExportMenu();
        void exportVectorCurrent();
      }
    });
  }
  document.addEventListener("pointerdown", (event) => {
    if (exportMenu.hidden) return;
    if (!(event.target instanceof Node)) return;
    if (!exportMenu.parentElement?.contains(event.target)) {
      closeExportMenu();
    }
  });
  exportMenu.parentElement?.addEventListener("focusout", (event) => {
    if (exportMenu.hidden) return;
    const next = event.relatedTarget;
    if (!(next instanceof Node)) {
      closeExportMenu();
      return;
    }
    if (!exportMenu.parentElement?.contains(next)) {
      closeExportMenu();
    }
  });
  deleteSetlistButton.addEventListener("click", () => {
    void deleteCurrent();
  });
  undoRestoreButton.addEventListener("click", () => {
    void undoRestore();
  });
  undoDeleteButton.addEventListener("click", () => {
    void runSessionUndo();
  });
  duplicateSetlistButton.addEventListener("click", () => {
    void duplicateCurrent();
  });
  splitSetlistButton.addEventListener("click", () => {
    void splitCurrent();
  });
  setlistArtistFilterSelect.addEventListener("change", () => {
    if (blockDuringPropagation()) {
      renderScopePicker();
      return;
    }
    const value = setlistArtistFilterSelect.value;
    if (value === LANDING_PICKER_VALUE) {
      if (pasteBusy) {
        setStatus("Scope switch blocked — paste in progress. Wait for it to finish.", "error");
        renderScopePicker();
        return;
      }
      // Reopen the landing page without leaving the scope.
      landingVisible = true;
      landingShowCreate = false;
      renderScopePicker();
      renderLanding();
      return;
    }
    if (value === UNFILED_SCOPE || artists.some((artist) => artist.id === value)) {
      void switchScope(value);
      return;
    }
    renderScopePicker();
  });
  setlistSelect.addEventListener("change", () => {
    void handleSetlistChange();
  });

  titleInput.addEventListener("input", () => {
    if (!current || captureGuard()) return;
    current.title = titleInput.value;
    markDirty();
    renderSetlistSelect();
    renderSheet();
  });
  venueInput.addEventListener("input", () => {
    if (!current || captureGuard()) return;
    current.venue = trimmedOrNull(venueInput.value);
    markDirty();
    renderSheet();
  });
  dateInput.addEventListener("input", () => {
    if (!current || captureGuard()) return;
    current.date = dateInput.value || null;
    markDirty();
    renderSetlistSelect();
    renderSheet();
  });
  targetRuntimeInput.addEventListener("change", () => {
    if (!current || captureGuard()) return;
    const committed = commitTargetRuntimeInput();
    if (!committed.ok) {
      setStatus(committed.error, "error");
      return;
    }
    if (committed.changed) {
      markDirty();
      renderSummary();
    }
  });
  setlistFileUnderSelect.addEventListener("change", () => {
    const value = setlistFileUnderSelect.value;
    if (captureGuard()) {
      renderFileUnder();
      return;
    }
    if (!value) {
      renderFileUnder();
      return;
    }
    void fileCurrentSetlist(value);
  });

  songSearch.addEventListener("input", renderLibrary);
  songSortSelect.addEventListener("change", () => {
    songSort = isSongSortKey(songSortSelect.value) ? songSortSelect.value : "title";
    renderLibrary();
  });
  songTuningOnlyInput.addEventListener("change", () => {
    tuningOnly = songTuningOnlyInput.checked;
    renderLibrary();
  });
  document.addEventListener("focusin", (event) => {
    if (!(event.target instanceof Element)) return;
    if (!event.target.closest("form.song-item-editor")) {
      pendingLibraryEditorFocus = null;
      if (libraryEditor) libraryEditor.focusMemory = null;
    }
  });
  songForm.addEventListener("submit", (event) => {
    void handleSongSubmit(event);
  });
  newSongTitle.addEventListener("input", syncNewSongDuplicateHint);
  newSongArtist.addEventListener("change", syncNewSongDuplicateHint);
  pasteForm.addEventListener("submit", (event) => {
    reviewPasteTitles(event);
  });
  pasteConfirmButton.addEventListener("click", () => {
    void confirmPasteTitles();
  });
  pasteCancelButton.addEventListener("click", cancelPasteReview);
  pasteTitles.addEventListener("input", () => {
    // Editing the pasted text invalidates the reviewed classification.
    if (pasteBusy || !pendingPaste) return;
    hidePastePreview();
    setStatus("Paste preview cleared — review the edited titles again.", "info");
  });
  pasteForm.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && pendingPaste && !pasteBusy) {
      event.preventDefault();
      cancelPasteReview();
    }
  });
  landingOverlay.addEventListener("click", (event) => {
    if (
      event.target instanceof HTMLElement &&
      event.target.closest("#landing-undo-delete")
    ) {
      void runSessionUndo();
    }
  });
  landingOverlay.addEventListener("keydown", (event) => {
    // Modal containment (#46): inert alone blocks the background but lets
    // Tab escape past the last control to <body>; wrap at both edges like
    // the choice/list dialogs.
    if (event.key === "Tab") {
      const focusable = Array.from(
        landingOverlay.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(
        (element) =>
          !("disabled" in element && element.disabled) && element.getClientRects().length > 0,
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !landingOverlay.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !landingOverlay.contains(active)) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    if (event.key === "Escape" && activeArtistId !== null) {
      event.preventDefault();
      // An open edit draft cancels first (focus returns to its Edit button)
      // instead of closing the landing page from under it.
      const editingId = artistFormState.mode === "edit" ? artistFormState.artistId : null;
      if (editingId !== null && !artistBusy) {
        cancelArtistEdit(editingId);
        return;
      }
      closeLanding();
    }
  });
  addBreakButton.addEventListener("click", addBreak);

  itemList.addEventListener("click", handleItemClick);
  bindDragReorder();

  logoFileInput.addEventListener("change", () => {
    void handleLogoFile();
  });
  logoRemoveButton.addEventListener("click", handleLogoRemove);
  logoResetButton.addEventListener("click", handleLogoReset);
  // Feature 29: the slider and radios always edit the setlist draft's own
  // geometry, whichever file the resolution chain displays. `input` updates
  // the output text and the sheet; no per-tick status.
  logoWidthInput.addEventListener("input", () => {
    if (!current) return;
    if (captureGuard()) {
      renderLogoControls();
      return;
    }
    current.logo.width_mm = clamp(
      Number(logoWidthInput.value),
      LOGO_MIN_WIDTH_MM,
      LOGO_MAX_WIDTH_MM,
    );
    logoWidthOutput.textContent = `${Math.round(current.logo.width_mm)} mm`;
    markDirty();
    renderSheet();
  });
  for (const radio of alignmentRadios) {
    radio.addEventListener("change", () => {
      if (!current || !radio.checked || !isLogoAlignment(radio.value)) return;
      if (captureGuard()) {
        renderLogoControls();
        return;
      }
      current.logo.alignment = radio.value;
      markDirty();
      renderSheet();
    });
  }
  grayscaleLogoInput.addEventListener("change", renderSheet);

  for (const [key, input] of sheetOptionInputs) {
    input.addEventListener("change", () => {
      if (!current) return;
      if (captureGuard()) {
        renderSheetOptions();
        return;
      }
      const options = withSheetDefaults(current.sheet_options);
      options[key] = input.checked;
      current.sheet_options = options;
      markDirty();
      renderSheet();
    });
  }

  for (const radio of pageModeRadios) {
    radio.addEventListener("change", () => {
      if (!current || !radio.checked || !isPageMode(radio.value)) return;
      if (captureGuard()) {
        renderPageModeControls();
        return;
      }
      current.page_mode = radio.value;
      markDirty();
      renderSheet();
    });
  }

  window.addEventListener("keydown", (event) => {
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (choiceDialogOpen) {
      // The modal owns the keyboard; still swallow the app's save/print
      // shortcuts so they cannot reach the browser/background while a choice
      // is pending.
      if (mod && (key === "s" || key === "p")) {
        event.preventDefault();
      }
      return;
    }
    if (mod && key === "p") {
      event.preventDefault();
      void printCurrent();
      return;
    }
    if (mod && key === "s") {
      event.preventDefault();
      // Inside a song editor, Ctrl/Cmd+S saves the song draft instead of the
      // setlist. The Add form gets the same treatment for consistency.
      if (event.target instanceof Element) {
        const editor = event.target.closest<HTMLFormElement>("form.song-item-editor");
        if (editor) {
          editor.requestSubmit();
          return;
        }
        if (songForm.contains(event.target)) {
          songForm.requestSubmit();
          return;
        }
        const landingForm = event.target.closest<HTMLFormElement>("form.landing-form");
        if (landingForm) {
          landingForm.requestSubmit();
          return;
        }
        const artistEditForm = event.target.closest<HTMLFormElement>("form.artist-form");
        if (artistEditForm) {
          artistEditForm.requestSubmit();
          return;
        }
      }
      void saveCurrent({ offerSongPropagation: true });
    }
  });

  window.addEventListener("beforeunload", (event) => {
    if (!hasUnsavedWork()) return;
    event.preventDefault();
    event.returnValue = "";
  });

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(fitPreview).observe(sheetScroll);
  } else {
    window.addEventListener("resize", fitPreview);
  }
}

async function init(): Promise<void> {
  applyPrintPlatformClass();
  logoWidthInput.min = String(LOGO_MIN_WIDTH_MM);
  logoWidthInput.max = String(LOGO_MAX_WIDTH_MM);
  // Gate the static editor before the first await: the Feature 29 migration
  // can spend time in backend saves, and nothing in the shell is bound yet.
  showStartupGate();

  try {
    const [loadedSongs, loadedArtists, loadedSetlists] = await Promise.all([
      api.listSongs(),
      api.listArtists(),
      api.listSetlists(),
    ]);
    adoptLoadedState(loadedSongs, loadedArtists, loadedSetlists, null, true);
    // Restore any persisted Feature 30 retry now that the caches are adopted.
    loadPendingArtistLogoPin();
  } catch (error) {
    backendAvailable = false;
    landingVisible = false;
    current = createDraft();
    dirty = true;
    setStatus(
      `Local backend unavailable (${describeError(error)}). Run the desktop app with \`npm run tauri dev\`.`,
      "error",
    );
  }

  if (backendAvailable) {
    // Feature 29: one deterministic startup pass over pre-upgrade setlists,
    // after the caches are adopted and only while the backend is available.
    await migrateDefaultSetlistLogoGeometry();
    // Feature 20: startup always lands on artist selection first. The scope is
    // session-only, so a fresh launch never resumes a previous artist.
    activeArtistId = null;
    landingVisible = true;
    landingShowCreate = false;
  }
  // Bind only after startup adopted (and migrated) the records: the migration
  // awaits backend saves, and live handlers during that window could overwrite
  // an in-flight edit with the migration's stale snapshot.
  bindEvents();
  renderAll();
  // Load the resolved logo even for a fresh (dirty) scope draft: a blank
  // setlist pre-assigned to an artist must show that artist's image.
  if (backendAvailable) {
    await loadLogoForCurrent();
  }
  fitPreview();
  document.fonts.ready.then(handleSheetLayout).catch(() => undefined);
}

/**
 * WebKitGTK (Tauri on Linux) prints at GTK's page-setup scale rather than the
 * CSS pixel scale, which makes a 271 mm frame taller than one sheet. Mark that
 * engine only; print.css sizes the frame stack down there. Chromium-based
 * WebView2 and WKWebView print the frames 1:1 and keep the class off.
 */
function applyPrintPlatformClass(): void {
  const ua = navigator.userAgent;
  const webkitGtk =
    ua.includes("AppleWebKit") && ua.includes("Linux") && !/Chrome|Chromium|Edg\//.test(ua);
  document.documentElement.classList.toggle("webkitgtk", webkitGtk);
}

// ---------------------------------------------------------------------------
// Session undo for deletes (issue #53)
// ---------------------------------------------------------------------------

/** Pushes an undo entry; the Undo button appears without taking focus. */
function pushSessionUndo(entry: SessionUndoEntry): void {
  sessionUndoStack.push(entry);
  syncSessionUndoButton();
}

/**
 * Expires every entry (user scope switch/entry, completed restore): deferred
 * logo removals run best-effort now that the caches reflect the post-delete
 * state — the backend reference check remains the authority at expiry.
 */
async function clearSessionUndo(): Promise<void> {
  // Artist-delete carve-out: the delete's own scope fallback sets this
  // one-shot flag so its fresh entry is not expired by that fallback
  // (the next user-initiated switch/entry clears normally).
  if (preserveSessionUndoOnNextScopeClear) {
    preserveSessionUndoOnNextScopeClear = false;
    return;
  }
  const entries = sessionUndoStack.splice(0, sessionUndoStack.length);
  syncSessionUndoButton();
  if (entries.length === 0 || !backendAvailable) return;

  const names = [...new Set(entries.flatMap((entry) => entry.deferredLogoFileNames))];
  for (const name of names) {
    // A retained old image may still be needed by a Feature 30 Edit retry.
    if (isPendingArtistLogoFile(name)) continue;
    try {
      await api.removeLogo(name);
    } catch {
      // Best-effort expiry cleanup: a leftover logo file is harmless.
    }
  }
}

function syncSessionUndoButton(): void {
  const top = sessionUndoStack[sessionUndoStack.length - 1];
  if (!top) {
    undoDeleteButton.hidden = true;
    undoDeleteButton.removeAttribute("aria-label");
  } else {
    undoDeleteButton.hidden = false;
    undoDeleteButton.setAttribute("aria-label", top.label);
  }
  // aria-disabled (not disabled) while busy: disabling the focused button
  // would drop keyboard focus to <body> (house pattern, cf. syncExportControls).
  if (undoBusy) undoDeleteButton.setAttribute("aria-disabled", "true");
  else undoDeleteButton.removeAttribute("aria-disabled");
  undoDeleteButton.disabled = !top;
  // Landing mirror (rebuilt by renderLanding; re-queried here per sync).
  const landingUndo = document.getElementById("landing-undo-delete");
  if (landingUndo instanceof HTMLButtonElement) {
    landingUndo.hidden = !top;
    if (top) landingUndo.setAttribute("aria-label", top.label);
    else landingUndo.removeAttribute("aria-label");
    if (undoBusy) landingUndo.setAttribute("aria-disabled", "true");
    else landingUndo.removeAttribute("aria-disabled");
    landingUndo.disabled = !top;
  }
}

/**
 * Runs the top undo attempt under the busy lock (mirroring propagation):
 * a resolved attempt pops its entry (deferred logos dropped, no
 * `remove_logo` call); a pending or thrown attempt keeps entry and button.
 */
async function runSessionUndo(): Promise<void> {
  if (undoBusy) return;
  const entry = sessionUndoStack[sessionUndoStack.length - 1];
  if (!entry) return;
  if (blockDuringPropagation()) return;
  if (captureGuard()) return;
  // The status line sits behind the landing overlay (workspace inert), so
  // an entry pushed by a landing-side artist delete is unreachable there —
  // and entering a scope normally would expire it. Dismiss the landing
  // into the Unfiled scope directly (no enterScope, no expiry) so the
  // attempt can run; with an active scope this is just closeLanding.
  if (landingVisible) {
    if (activeArtistId === null) {
      activeArtistId = UNFILED_SCOPE;
      landingVisible = false;
      reselectCurrentInScope();
      syncLandingInert();
      renderAll();
    } else {
      closeLanding();
    }
  }
  if (choiceDialogOpen || backingUp || restoring || artistDeleting) {
    setStatus(
      "Wait for the current request to finish before restoring deleted records.",
      "info",
    );
    return;
  }

  undoBusy = true;
  syncPropagationLock(true);
  syncSessionUndoButton();

  let outcome: SessionUndoAttempt;
  try {
    outcome = await entry.attempt();
  } catch (error) {
    outcome = {
      message: `Could not undo: ${describeError(error)}`,
      kind: "error",
      pending: true,
    };
  }

  if (!outcome.pending && sessionUndoStack[sessionUndoStack.length - 1] === entry) {
    sessionUndoStack.pop();
  }
  // Clear the flag before unlocking: logo-control renders read it, so the
  // release render must see the lock as already gone.
  undoBusy = false;
  syncPropagationLock(false);
  syncSessionUndoButton();
  // Hiding the clicked button (consumed, empty stack) drops focus to
  // <body>; land on the next entry's button or a stable control instead.
  if (isPageFocusLost()) {
    if (sessionUndoStack.length > 0) undoDeleteButton.focus();
    else setlistArtistFilterSelect.focus();
  }
  setStatus(outcome.message, outcome.kind);
}

/** Canonical deep equality for freshness checks (sorted-key JSON). */
function recordsEqual(left: unknown, right: unknown): boolean {
  return canonicalRecordJson(left) === canonicalRecordJson(right);
}

function canonicalRecordJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalRecordJson(entry)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalRecordJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// ---------------------------------------------------------------------------
// Setlist lifecycle
// ---------------------------------------------------------------------------

function createDraft(): Setlist {
  const now = new Date().toISOString();
  return {
    id: newId(),
    title: "Untitled setlist",
    venue: null,
    date: null,
    items: [],
    logo: {
      file_name: null,
      width_mm: DEFAULT_LOGO_WIDTH_MM,
      alignment: "Center",
    },
    sheet_options: { ...DEFAULT_SHEET_OPTIONS },
    page_mode: DEFAULT_PAGE_MODE,
    target_runtime_secs: null,
    artist_id: null,
    created_at: now,
    updated_at: now,
  };
}

function cloneSetlist(setlist: Setlist): Setlist {
  return {
    ...setlist,
    items: normalizeSetlistItems(setlist.items).map((item) =>
      "Song" in item ? { Song: { ...item.Song } } : { Break: { ...item.Break } },
    ),
    logo: { ...setlist.logo },
    sheet_options: withSheetDefaults(setlist.sheet_options),
    page_mode: withPageModeDefaults(setlist.page_mode),
    target_runtime_secs: normalizeTargetRuntimeSecs(setlist.target_runtime_secs),
    artist_id: normalizeArtistId(setlist.artist_id),
  };
}

/**
 * Replaces the in-memory caches with a fresh backend snapshot and selects the
 * requested setlist when it is still in scope (otherwise the first in-scope one).
 */
function adoptLoadedState(
  loadedSongs: Song[],
  loadedArtists: Artist[],
  loadedSetlists: Setlist[],
  preferredId?: string | null,
  preservePendingLogoPin = false,
): void {
  adoptArtists(loadedArtists);
  songs = loadedSongs.map((song) => ({
    ...song,
    artist_id: normalizeArtistId(song.artist_id),
  }));
  sortSongsByTitle();
  libraryEditor = null;
  pendingLibraryEditorFocus = null;
  // A restored/adopted cache supersedes any Feature 30 retry. The first
  // startup adopt preserves the persisted record so `init` can restore it.
  if (!preservePendingLogoPin) clearPendingArtistLogoPin();
  setlists = loadedSetlists.map((setlist) => ({
    ...setlist,
    items: normalizeSetlistItems(setlist.items),
    sheet_options: withSheetDefaults(setlist.sheet_options),
    page_mode: withPageModeDefaults(setlist.page_mode),
    target_runtime_secs: normalizeTargetRuntimeSecs(setlist.target_runtime_secs),
    artist_id: normalizeArtistId(setlist.artist_id),
  }));
  sortSetlists();

  // A scope pointing at a deleted record cannot survive a reload: drop back to
  // the landing page instead of showing an empty artist scope.
  if (
    activeArtistId !== null &&
    activeArtistId !== UNFILED_SCOPE &&
    !artists.some((artist) => artist.id === activeArtistId)
  ) {
    activeArtistId = null;
    landingVisible = true;
  }

  const inScope = setlists.filter((setlist) => setlistInScope(setlist));
  const preferred = preferredId ? inScope.find((setlist) => setlist.id === preferredId) : undefined;
  const next = preferred ?? inScope[0];
  current = next ? cloneSetlist(next) : blankDraftForScope();
  dirty = !next;
}

/**
 * Feature 29 startup migration (deterministic, idempotent, no schema/model
 * marker, no schema bump). Pinned rule: for every setlist with **no own logo**
 * whose live artist has a logo, copy the artist's current width (clamped
 * 10–80) and alignment into the setlist's stored logo config — but only while
 * the setlist's stored geometry is still exactly the default (`40` mm and
 * `Center`). Runs on the first startup after the upgrade, after the caches are
 * adopted.
 *
 * "First startup" is recorded by a UI-level localStorage guard
 * (`LOGO_GEOMETRY_MIGRATION_KEY`), not by a model field or backup/schema flag.
 * That keeps the upgrade one-time: a setlist the user later deliberately leaves
 * at 40/Center, a newly created setlist, and a restored 40/Center record are
 * not re-adopted. The guard also stores the ids of records whose save failed,
 * so later starts retry only those records instead of reopening the whole
 * pass. If localStorage is unavailable the pass simply re-runs next start (the
 * rule is idempotent and only touches default-valued records).
 *
 * Setlists with an own logo, an artist without a logo, a dangling artist id,
 * or a non-default geometry keep their stored values untouched. Saves go
 * through the normal `api.saveSetlist` (these setlists are filed — the live
 * artist exists) and never report a status message.
 */
async function migrateDefaultSetlistLogoGeometry(): Promise<void> {
  if (!backendAvailable) return;

  const state = readLogoGeometryMigrationState();
  if (state.done && state.failed.length === 0) return;
  // A completed pass only retries its recorded failures; new/reset 40/Center
  // setlists are never migrated again.
  const retryIds = state.done ? new Set(state.failed) : null;

  const failures = new Set<string>();
  for (const setlist of [...setlists]) {
    if (retryIds && !retryIds.has(setlist.id)) continue;
    if (setlist.logo.file_name) continue;
    if (setlist.logo.width_mm !== DEFAULT_LOGO_WIDTH_MM) continue;
    if (setlist.logo.alignment !== "Center") continue;

    const artist = findArtistById(artists, normalizeArtistId(setlist.artist_id));
    if (!artist?.logo.file_name) continue;

    const migratedLogo = {
      ...setlist.logo,
      width_mm: clamp(artist.logo.width_mm, LOGO_MIN_WIDTH_MM, LOGO_MAX_WIDTH_MM),
      alignment: artist.logo.alignment,
    };
    // The artist may itself sit at the default; the copy would be a no-op, so
    // leave the record (and the storage write) alone.
    if (
      migratedLogo.width_mm === setlist.logo.width_mm &&
      migratedLogo.alignment === setlist.logo.alignment
    ) {
      continue;
    }

    const migrated: Setlist = { ...setlist, logo: migratedLogo };

    try {
      const saved = await api.saveSetlist(migrated);
      const index = setlists.findIndex((entry) => entry.id === saved.id);
      if (index >= 0) setlists[index] = cloneSetlist(saved);
      // Never replace a draft the user could have started editing; at startup
      // this is the clean adopted copy, but keep the guard local like the
      // artist-delete loop.
      if (current?.id === saved.id && !dirty) current = cloneSetlist(saved);
    } catch {
      // Leave the stored geometry untouched; only this id is retried next
      // start. No status line.
      failures.add(setlist.id);
    }
  }

  writeLogoGeometryMigrationState({ done: true, failed: [...failures] });

  // The normal save bumps `updated_at`; keep the in-memory order consistent
  // with what the next load will show.
  sortSetlists();
}

interface LogoGeometryMigrationState {
  /** True once the first post-upgrade pass completed. */
  done: boolean;
  /** Setlists whose save failed; retried on later starts. */
  failed: string[];
}

/** Reads the one-time Feature 29 migration guard (fresh state when unavailable). */
function readLogoGeometryMigrationState(): LogoGeometryMigrationState {
  try {
    const raw = localStorage.getItem(LOGO_GEOMETRY_MIGRATION_KEY);
    if (!raw) return { done: false, failed: [] };
    const parsed = JSON.parse(raw) as Partial<LogoGeometryMigrationState> | null;
    const failed = Array.isArray(parsed?.failed)
      ? parsed.failed.filter((id): id is string => typeof id === "string")
      : [];
    return { done: parsed?.done === true, failed };
  } catch {
    return { done: false, failed: [] };
  }
}

/** Records the one-time Feature 29 migration guard; best-effort only. */
function writeLogoGeometryMigrationState(state: LogoGeometryMigrationState): void {
  try {
    localStorage.setItem(LOGO_GEOMETRY_MIGRATION_KEY, JSON.stringify(state));
  } catch {
    // Storage unavailable: the next start re-checks default-valued records.
  }
}

/**
 * Replaces the artist cache from a backend snapshot and discards any open
 * artist-form draft, because it may point at a record that no longer exists.
 * Uncommitted logo files are cleaned up best-effort.
 */
function adoptArtists(loadedArtists: Artist[]): void {
  discardArtistDraftLogos(artistFormState);
  invalidateArtistLogoPreview();
  artistFormState = createArtistFormState();

  artists = loadedArtists
    .map((artist) => ({
      ...artist,
      name: artist.name.trim(),
      logo: { ...artist.logo },
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

interface NewSetlistTemplate {
  id: string;
  title: string;
  breaks: ReadonlyArray<{ label: string; duration_secs: number }>;
}

/** Starter skeletons (#32): breaks only, editable, never songs or persisted state. */
const NEW_SETLIST_TEMPLATES: readonly NewSetlistTemplate[] = [
  {
    id: "single",
    title: "45-minute set",
    breaks: [{ label: "Break", duration_secs: 5 * 60 }],
  },
  {
    id: "two-sets",
    title: "Two sets with an intermission",
    breaks: [{ label: "Intermission", duration_secs: 15 * 60 }],
  },
  {
    id: "wedding",
    title: "Three wedding sets",
    breaks: [
      { label: "Dinner", duration_secs: 30 * 60 },
      { label: "Break", duration_secs: 15 * 60 },
    ],
  },
];

function formatTemplateBreaks(template: NewSetlistTemplate): string {
  return template.breaks
    .map((entry) => `${entry.label} ${formatBreakDuration(entry.duration_secs)}`)
    .join(" · ");
}

function blockNewSetlist(): boolean {
  if (blockDuringPropagation()) return true;
  if (isUnfiledScope()) {
    setStatus(
      "New setlist is unavailable in the Unfiled scope — switch to an artist scope to create one.",
      "info",
    );
    return true;
  }
  if (captureGuard()) return true;
  if (!ensureBackend()) return true;
  return !activeScopeArtist();
}

async function createNewSetlistDraft(template?: NewSetlistTemplate): Promise<void> {
  pendingLogoRemovals.clear();
  // New setlists pre-assign the active artist; there is no other path to a
  // filed setlist. The assignment is a normal unsaved edit from here on.
  const draft = blankDraftForScope();
  if (template) {
    draft.items = template.breaks.map((entry) => ({
      Break: { duration_secs: entry.duration_secs, note: null, label: entry.label },
    }));
  }
  current = draft;
  dirty = true;
  clearLogoPreview();
  logoFileInput.value = "";
  renderAll();
  titleInput.focus();
  titleInput.select();
  // A New setlist pre-assigned from the header picker may inherit the artist's
  // logo; load it like any other setlist switch.
  if (backendAvailable) {
    await loadLogoForCurrent();
  }
}

/** One-click Empty stays the default; Templates is the separate dialog path. */
async function startNewSetlist(): Promise<void> {
  if (blockNewSetlist()) return;
  if (!(await confirmDiscard())) return;
  await createNewSetlistDraft();
}

async function startNewSetlistFromTemplate(): Promise<void> {
  if (blockNewSetlist()) return;

  const chosen = await showListDialog({
    heading: "New setlist from template",
    description:
      "Choose a starting shape — templates add editable breaks only, never songs, a title, or a target runtime.",
    options: NEW_SETLIST_TEMPLATES.map((template) => ({
      value: template.id,
      title: template.title,
      meta: formatTemplateBreaks(template),
    })),
    cancelLabel: "Cancel",
    restoreFocus: () => newSetlistTemplateButton.focus(),
  });
  if (chosen === null) return;
  if (!(await confirmDiscard())) {
    newSetlistTemplateButton.focus();
    return;
  }

  const template = NEW_SETLIST_TEMPLATES.find((entry) => entry.id === chosen);
  if (!template) return;
  await createNewSetlistDraft(template);
}

/**
 * Shared setlist loader behind the header picker and the song-history dialog
 * (issue #29): the same propagation/capture guards and dirty discard guard,
 * then a clone of the cached setlist becomes the draft. The lookup searches
 * the whole saved cache, not the picker's scoped options, so a cross-scope
 * guest setlist loads exactly like the header path loads it — the scope
 * itself never changes, and `renderSetlistSelect` keeps the out-of-scope
 * current setlist selectable. Returns true only when a different setlist was
 * loaded; a missing id, the already-open setlist, a guard, or a declined
 * discard all return false with the draft untouched.
 */
async function loadSetlistById(id: string): Promise<boolean> {
  if (!current) return false;
  if (blockDuringPropagation()) return false;
  if (captureGuard()) return false;

  const next = setlists.find((setlist) => setlist.id === id);
  if (!next || next.id === current.id) return false;

  if (!(await confirmDiscard())) return false;

  pendingLogoRemovals.clear();
  clearLogoPreview();
  current = cloneSetlist(next);
  dirty = false;
  dirtyIndicator.hidden = true;
  renderAll();
  await loadLogoForCurrent();
  fitPreview();
  return true;
}

async function handleSetlistChange(): Promise<void> {
  if (!current) return;
  const loaded = await loadSetlistById(setlistSelect.value);
  if (!loaded) {
    setlistSelect.value = current.id;
  }
}

/** Backend/validation message from the last failed `saveCurrent`, if any. */
let lastSaveError: string | null = null;

/**
 * Saves the current setlist. `offerSongPropagation` is set only by the explicit
 * Save button and the setlist Ctrl/Cmd+S path; Print, Duplicate, Split, Back
 * up, File under…, and auto-saves leave it off so no modal interrupts them.
 */
async function saveCurrent(
  options: { offerSongPropagation?: boolean } = {},
): Promise<boolean> {
  if (blockDuringPropagation()) return false;
  if (!current || captureGuard()) return false;
  lastSaveError = null;

  if (!backendAvailable) {
    lastSaveError = "Local backend unavailable — changes cannot be saved.";
    setStatus("Backend unavailable — changes cannot be saved.", "error");
    return false;
  }

  current.title = current.title.trim();
  if (!current.title) {
    lastSaveError = "Give the setlist a title before saving.";
    setStatus("Give the setlist a title before saving.", "error");
    titleInput.focus();
    return false;
  }
  titleInput.value = current.title;

  // Like break durations below, `change` does not fire for Ctrl/Cmd+S while
  // the target field still has focus, so commit its raw text before saving.
  const targetCommitted = commitTargetRuntimeInput();
  if (!targetCommitted.ok) {
    targetRuntimeInput.focus();
    lastSaveError = targetCommitted.error;
    setStatus(targetCommitted.error, "error");
    return false;
  }
  if (targetCommitted.changed) {
    markDirty();
    renderSummary();
  }

  // Commit every rendered break field before the backend call. `change` does
  // not fire for Ctrl/Cmd+S while the field still has focus, so validating only
  // the raw text would save the previous model value.
  const breakDurationInputs = Array.from(
    itemList.querySelectorAll<HTMLInputElement>('input[data-field="break-duration"]'),
  );
  for (const input of breakDurationInputs) {
    const row = input.closest<HTMLElement>(".item-row");
    const index = Number(row?.dataset.index);
    const item = Number.isInteger(index) ? current.items[index] : undefined;
    if (!item || !("Break" in item)) {
      lastSaveError =
        "Could not find the break for this duration field. Reopen the setlist and try again.";
      setStatus(
        "Could not find the break for this duration field. Reopen the setlist and try again.",
        "error",
      );
      return false;
    }

    const committed = commitBreakDurationInput(input, item.Break);
    if (!committed.ok) {
      const details = input.closest("details");
      if (details) details.open = true;
      input.focus();
      lastSaveError = committed.error;
      setStatus(committed.error, "error");
      return false;
    }

    // The save-path commit bypasses the field's `change` handler, so reflect a
    // real edit in the dirty state and sheet immediately. A later invalid field
    // must not leave an earlier valid commit looking clean or unrendered.
    if (committed.changed) {
      markDirty();
      renderSheet();
    }
  }

  // The editor rejects invalid input as it is typed; this guards values loaded
  // from older files (or set programmatically) before the backend sees them.
  // Rust validation remains the authority.
  const invalidBreak = current.items.find(
    (item) =>
      "Break" in item &&
      (!Number.isInteger(item.Break.duration_secs) ||
        item.Break.duration_secs < 0 ||
        item.Break.duration_secs > MAX_BREAK_SECS),
  );
  if (invalidBreak) {
    lastSaveError = `Break durations must be between 0:00 and 600:00 (${MAX_BREAK_SECS} seconds). Fix the break length before saving.`;
    setStatus(
      `Break durations must be between 0:00 and 600:00 (${MAX_BREAK_SECS} seconds). Fix the break length before saving.`,
      "error",
    );
    return false;
  }

  const cachedBeforeSave = current
    ? setlists.find((setlist) => setlist.id === current?.id)
    : undefined;
  const previousSetlist = cachedBeforeSave ? cloneSetlist(cachedBeforeSave) : null;

  try {
    const saved = await api.saveSetlist(current);
    const savedSetlist = {
      ...saved,
      artist_id: normalizeArtistId(saved.artist_id),
      target_runtime_secs: normalizeTargetRuntimeSecs(saved.target_runtime_secs),
    };
    current = savedSetlist;
    dirty = false;
    dirtyIndicator.hidden = true;

    // Keep the editor copy separate from the cache so discarding an edit never
    // mutates the last saved version.
    const cached = cloneSetlist(saved);
    const existingIndex = setlists.findIndex((setlist) => setlist.id === saved.id);
    if (existingIndex >= 0) {
      setlists[existingIndex] = cached;
    } else {
      setlists.push(cached);
    }
    sortSetlists();

    await cleanupPendingLogoRemovals();

    renderMeta();
    renderScopePicker();
    renderSetlistSelect();
    renderFileUnder();
    // renderLibrary rebuilds every row, which would drop keyboard focus to
    // <body>; capture a row button or inline-editor field first and put it
    // back on the rebuilt control (outside the list, focus is untouched).
    const editorFocus = captureLibraryEditorFocus();
    const rowButtonFocus = captureLibraryRowButtonFocus();
    renderLibrary();
    if (!restoreLibraryRowButtonFocus(rowButtonFocus)) {
      if (editorFocus && !restoreLibraryEditorFocus(editorFocus)) {
        pendingLibraryEditorFocus = editorFocus;
      }
    }
    renderSheet();
    await refreshLogoIfChanged();

    // Rust is the authority for the saved duration; the local sum is only a
    // fallback if the follow-up call fails for an unrelated reason.
    const totalSecs = await api
      .setlistDuration(saved.id)
      .catch(() => setlistDurationSecs(saved));
    setStatus(
      `Saved “${saved.title}” · ${formatRuntime(totalSecs)} total runtime.`,
      "success",
    );

    if (options.offerSongPropagation) {
      try {
        await offerSetlistSongPropagation(previousSetlist, savedSetlist);
      } catch (error) {
        setStatus(
          `Setlist saved, but the library copy check failed: ${describeError(error)}.`,
          "error",
        );
        saveSetlistButton.focus();
      }
    }
    return true;
  } catch (error) {
    lastSaveError = `Could not save: ${describeError(error)}`;
    setStatus(`Could not save: ${describeError(error)}`, "error");
    return false;
  }
}

async function deleteCurrent(): Promise<void> {
  if (blockDuringPropagation()) return;
  if (!current || captureGuard()) return;

  const persisted = setlists.some((setlist) => setlist.id === current?.id);
  const pristineBlank = !persisted && isPristineBlankDraft(current);
  // Snapshot the persisted cache version before any write (never the dirty
  // draft): undo restores exactly this. An unfiled snapshot gets no Undo.
  const persistedVersion = persisted
    ? setlists.find((setlist) => setlist.id === current?.id)
    : undefined;
  const snapshot = persistedVersion ? cloneSetlist(persistedVersion) : null;
  const undoable = snapshot !== null && normalizeArtistId(snapshot.artist_id) !== null;
  const hadUnsavedEdits = Boolean(
    snapshot && dirty && !recordsEqual(cloneSetlist(current), snapshot),
  );
  if (!pristineBlank) {
    const confirmed = await showConfirmDialog({
      heading: persisted ? "Delete setlist?" : "Discard setlist?",
      message: persisted
        ? undoable
          ? `Delete “${current.title}”? You can undo this from the status line right after.`
          : `Delete “${current.title}”? This cannot be undone.`
        : "Discard this unsaved setlist?",
      confirmLabel: persisted ? "Delete" : "Discard",
      destructive: true,
    });
    if (!confirmed) return;
  }

  if (persisted) {
    if (!ensureBackend()) return;
    try {
      await api.deleteSetlist(current.id);
      setlists = setlists.filter((setlist) => setlist.id !== current?.id);

      if (snapshot && undoable) {
        // The own-logo removal is deferred to expiry (a consumed undo drops
        // it without calling `remove_logo`): the restored record points at
        // the same plain file name again.
        const persistedSnapshot = snapshot;
        const detachedLogo = persistedSnapshot.logo.file_name;
        pushSessionUndo({
          label: `Undo delete of “${displaySetlistTitle(persistedSnapshot)}”`,
          deferredLogoFileNames: detachedLogo ? [detachedLogo] : [],
          attempt: async (): Promise<SessionUndoAttempt> => {
            const title = displaySetlistTitle(persistedSnapshot);
            if (setlists.some((setlist) => setlist.id === persistedSnapshot.id)) {
              return {
                message: `Skipped “${title}”: it exists again.`,
                kind: "info",
                pending: false,
              };
            }
            try {
              const saved = await api.saveSetlist(cloneSetlist(persistedSnapshot));
              const cached = cloneSetlist({
                ...saved,
                artist_id: normalizeArtistId(saved.artist_id),
                target_runtime_secs: normalizeTargetRuntimeSecs(saved.target_runtime_secs),
              });
              const existingIndex = setlists.findIndex(
                (setlist) => setlist.id === cached.id,
              );
              if (existingIndex >= 0) {
                setlists[existingIndex] = cached;
              } else {
                setlists.push(cached);
              }
              sortSetlists();
              renderAll();
              await refreshLogoIfChanged();
              return {
                message: hadUnsavedEdits
                  ? `Restored “${title}” — unsaved changes from before the delete were not kept.`
                  : `Restored “${title}”.`,
                kind: "success",
                pending: false,
              };
            } catch (error) {
              return {
                message: `Could not restore “${title}”: ${describeError(error)}. Undo again to retry.`,
                kind: "error",
                pending: true,
              };
            }
          },
        });
      } else {
        const detachedLogo = snapshot?.logo.file_name ?? persistedVersion?.logo.file_name;
        if (
          detachedLogo &&
          !isPendingArtistLogoFile(detachedLogo) &&
          !setlists.some((setlist) => setlist.logo.file_name === detachedLogo)
        ) {
          await api.removeLogo(detachedLogo).catch(() => undefined);
        }
      }
    } catch (error) {
      setStatus(`Could not delete: ${describeError(error)}`, "error");
      return;
    }
  }

  pendingLogoRemovals.clear();
  clearLogoPreview();
  // Stay inside the active scope: the next setlist is the first remaining
  // in-scope one, otherwise a blank draft for the scope.
  const next = setlists.find((setlist) => setlistInScope(setlist));
  current = next ? cloneSetlist(next) : blankDraftForScope();
  dirty = !next;
  renderAll();
  // Also for a dirty blank draft: the new scope's artist image must show.
  if (backendAvailable) {
    await loadLogoForCurrent();
  }
}

let duplicating = false;

/**
 * Duplicates the current setlist as a preset base under a fresh id. A dirty
 * editor is saved first (the Print/Backup rule), so the copy is made from the
 * persisted state; the source is never mutated and a failure leaves the editor
 * and cache where they were.
 */
async function duplicateCurrent(): Promise<void> {
  if (blockDuringPropagation()) return;
  if (!current || duplicating || captureGuard()) return;
  if (!ensureBackend()) return;

  duplicating = true;
  duplicateSetlistButton.disabled = true;

  try {
    if (dirty) {
      const saved = await saveCurrent();
      if (!saved) {
        const guidance = unfiledSaveGuidance("duplicating");
        if (guidance) setStatus(guidance, "error");
        return;
      }
    }
    if (!current) return;

    const sourceTitle = current.title.trim() || "Untitled setlist";
    const now = new Date().toISOString();
    // `cloneSetlist` deep-copies items, logo config, sheet options, page mode,
    // target runtime, and artist id. Song snapshot ids stay as values, not references.
    const copy = cloneSetlist(current);
    copy.id = newId();
    copy.title = duplicateSetlistTitle(sourceTitle);
    copy.created_at = now;
    copy.updated_at = now;

    try {
      const saved = await api.saveSetlist(copy);
      // Keep the cache and editor copies separate, as saveCurrent does.
      const cached = cloneSetlist(saved);
      const existingIndex = setlists.findIndex((setlist) => setlist.id === saved.id);
      if (existingIndex >= 0) {
        setlists[existingIndex] = cached;
      } else {
        setlists.push(cached);
      }
      sortSetlists();
      current = cloneSetlist(cached);
      dirty = false;
      dirtyIndicator.hidden = true;

      renderAll();
      // The copy shares the logo file, so the existing preview stays valid.
      await refreshLogoIfChanged();
      fitPreview();
      setStatus(`Duplicated “${sourceTitle}” as “${saved.title}”.`, "success");
    } catch (error) {
      setStatus(`Could not duplicate setlist: ${describeError(error)}`, "error");
    }
  } finally {
    duplicating = false;
    duplicateSetlistButton.disabled = false;
  }
}

/**
 * `Setlist` → `Setlist (copy)`, incrementing the suffix instead of stacking
 * copies. The source is trimmed before the suffix is stripped, so
 * `X (copy) ` and ` X (copy)` continue the chain as `X (copy 2)`; a blank
 * title falls back to `Untitled setlist`. Mirrors `duplicateSongTitle`'s suffix
 * stripping, but setlist titles compare trimmed and case-insensitively.
 */
function duplicateSetlistTitle(title: string): string {
  const trimmed = title.trim() || "Untitled setlist";
  const base =
    trimmed.replace(/\s+\(copy(?: \d+)?\)$/i, "").trim() || "Untitled setlist";
  const used = new Set(setlists.map((setlist) => setlist.title.trim().toLocaleLowerCase()));

  let candidate = `${base} (copy)`;
  let index = 2;
  while (used.has(candidate.trim().toLocaleLowerCase())) {
    candidate = `${base} (copy ${index})`;
    index += 1;
  }
  return candidate;
}

let splitting = false;

interface SplitBoundaryOption extends ListDialogOption {
  /** Short item identity for the success status. */
  boundaryLabel: string;
}

/** Boundary options labelled by the editor's song numbering / break label. */
function buildSplitBoundaries(items: readonly SetlistItem[]): SplitBoundaryOption[] {
  const options: SplitBoundaryOption[] = [];
  let songNumber = 0;
  for (let index = 0; index < items.length - 1; index += 1) {
    const item = items[index];
    let title: string;
    let boundaryLabel: string;
    if ("Song" in item) {
      songNumber += 1;
      const songTitle = displaySongTitle(item.Song);
      title = `After song ${songNumber}: “${songTitle}”`;
      boundaryLabel = `song ${songNumber} (“${songTitle}”)`;
    } else {
      const label = item.Break.label?.trim() || "Break";
      title = `After break: ${label}`;
      boundaryLabel = `break “${label}”`;
    }
    const keepCount = index + 1;
    const moveCount = items.length - keepCount;
    options.push({
      value: String(keepCount),
      title,
      meta: `Keep first ${keepCount} ${keepCount === 1 ? "item" : "items"} · move ${moveCount} ${moveCount === 1 ? "item" : "items"} to the new setlist`,
      boundaryLabel,
    });
  }
  return options;
}

/**
 * Splits the current setlist after a chosen boundary into two persisted
 * setlists: the original keeps the first half and stays current/clean; the new
 * second half copies metadata under a fresh id and `(split)` title. The dialog
 * reads the draft first so Cancel never saves; a chosen boundary then saves a
 * dirty editor before writing. The second half is saved first and removed
 * best-effort if saving the shortened original fails; cleanup failure names
 * the orphan. Boundary breaks stay with the first half.
 */
async function splitCurrent(): Promise<void> {
  if (blockDuringPropagation()) return;
  if (!current || splitting || captureGuard()) return;
  if (!ensureBackend()) return;
  if (current.items.length < 2) {
    setStatus("Add at least two items before splitting this setlist.", "error");
    return;
  }
  if (!findArtistById(artists, normalizeArtistId(current.artist_id))) {
    setStatus(
      "This setlist has no artist — use File under… to file it before splitting.",
      "error",
    );
    return;
  }

  splitting = true;
  try {
    const draftItems = cloneSetlist(current).items;
    const draftTitle = displaySetlistTitle(current);
    const boundaries = buildSplitBoundaries(draftItems);
    const chosen = await showListDialog({
      heading: `Split “${draftTitle}” after…`,
      description:
        "The original keeps the items up to the chosen one and stays open; the rest move to a new setlist with a (split) title. If the chosen item is a break, it stays with the first half.",
      options: boundaries,
      cancelLabel: "Cancel",
      restoreFocus: () => splitSetlistButton.focus(),
    });
    if (chosen === null) return;
    const chosenBoundary = boundaries.find((option) => option.value === chosen);
    const splitAfter = Number(chosen);
    if (!chosenBoundary || !Number.isInteger(splitAfter) || splitAfter < 1) return;

    splitSetlistButton.disabled = true;
    if (dirty) {
      const saved = await saveCurrent();
      if (!saved) {
        const guidance = unfiledSaveGuidance("splitting");
        if (guidance) setStatus(guidance, "error");
        return;
      }
    }
    if (!current) return;
    const source = cloneSetlist(current);
    if (source.items.length !== draftItems.length || splitAfter >= source.items.length) {
      setStatus("The setlist changed before it could be split. Try again.", "error");
      return;
    }
    const sourceTitle = displaySetlistTitle(source);

    const now = new Date().toISOString();
    const firstItems = cloneSetlist(source).items.slice(0, splitAfter);
    const secondItems = cloneSetlist(source).items.slice(splitAfter);
    const originalFirst = cloneSetlist(source);
    originalFirst.items = firstItems;
    originalFirst.updated_at = now;
    const secondHalf = cloneSetlist(source);
    secondHalf.items = secondItems;
    secondHalf.id = newId();
    secondHalf.title = splitSetlistTitle(sourceTitle);
    secondHalf.created_at = now;
    secondHalf.updated_at = now;

    let savedSecond: Setlist;
    try {
      savedSecond = await api.saveSetlist(secondHalf);
    } catch (error) {
      setStatus(
        `Could not split setlist: ${describeError(error)}. No split changes were saved.`,
        "error",
      );
      return;
    }

    let savedOriginal: Setlist;
    try {
      savedOriginal = await api.saveSetlist(originalFirst);
    } catch (error) {
      const cleaned = await api
        .deleteSetlist(savedSecond.id)
        .then(() => true)
        .catch(() => false);
      if (cleaned) {
        setStatus(
          `Could not split setlist: ${describeError(error)}. No split changes were saved.`,
          "error",
        );
      } else {
        if (!setlists.some((entry) => entry.id === savedSecond.id)) {
          setlists.push(cloneSetlist(savedSecond));
        }
        sortSetlists();
        renderAll();
        setStatus(
          `Could not split setlist: ${describeError(error)}. The new half “${savedSecond.title}” was saved — find it in its artist's setlist picker and delete it.`,
          "error",
        );
      }
      return;
    }

    const originalIndex = setlists.findIndex((entry) => entry.id === savedOriginal.id);
    if (originalIndex >= 0) {
      setlists[originalIndex] = cloneSetlist(savedOriginal);
    } else {
      setlists.push(cloneSetlist(savedOriginal));
    }
    setlists.push(cloneSetlist(savedSecond));
    sortSetlists();
    current = cloneSetlist(savedOriginal);
    dirty = false;
    dirtyIndicator.hidden = true;

    renderAll();
    await refreshLogoIfChanged();
    fitPreview();
    setStatus(
      `Split “${sourceTitle}” after ${chosenBoundary.boundaryLabel} — second half saved as “${savedSecond.title}”.`,
      "success",
    );
  } finally {
    splitting = false;
    splitSetlistButton.disabled = false;
    if (isPageFocusLost()) splitSetlistButton.focus();
  }
}

/**
 * `Setlist` → `Setlist (split)`, incrementing the suffix instead of stacking
 * splits; same suffix stripping/case-insensitive comparison as Duplicate.
 */
function splitSetlistTitle(title: string): string {
  const trimmed = title.trim() || "Untitled setlist";
  const base =
    trimmed.replace(/\s+\(split(?: \d+)?\)$/i, "").trim() || "Untitled setlist";
  const used = new Set(setlists.map((setlist) => setlist.title.trim().toLocaleLowerCase()));

  let candidate = `${base} (split)`;
  let index = 2;
  while (used.has(candidate.trim().toLocaleLowerCase())) {
    candidate = `${base} (split ${index})`;
    index += 1;
  }
  return candidate;
}

function isExportMenuOpen(): boolean {
  return !exportMenu.hidden;
}

function openExportMenu(focus: "first" | "last" = "first"): void {
  if (exporting) return;
  exportMenu.hidden = false;
  exportButton.setAttribute("aria-expanded", "true");
  focusExportMenuItem(focus);
}

function closeExportMenu(returnFocus = false): void {
  if (exportMenu.hidden) {
    exportButton.setAttribute("aria-expanded", "false");
    if (returnFocus) exportButton.focus();
    return;
  }
  exportMenu.hidden = true;
  exportButton.setAttribute("aria-expanded", "false");
  if (returnFocus) exportButton.focus();
}

function focusExportMenuItem(target: "first" | "last" | number): void {
  const enabled = exportMenuItems.filter((item) => !item.disabled);
  if (enabled.length === 0) return;
  if (target === "first") {
    enabled[0].focus();
    return;
  }
  if (target === "last") {
    enabled[enabled.length - 1].focus();
    return;
  }
  const active = document.activeElement;
  const index = enabled.indexOf(active as HTMLButtonElement);
  const next = enabled[(index + target + enabled.length) % enabled.length];
  (next ?? enabled[0]).focus();
}

function syncExportControls(disabled: boolean): void {
  printButton.disabled = disabled;
  exportButton.disabled = disabled;
  for (const item of exportMenuItems) {
    item.disabled = disabled;
  }
}

/**
 * Refuses editor mutations while an export capture owns the sheet DOM.
 * `renderSheet` already ignores edits mid-capture; this keeps the model from
 * changing underneath it so captures never tear.
 */
function captureGuard(): boolean {
  if (undoBusy) {
    setStatus("Restoring deleted records — wait for it to finish.", "info");
    return true;
  }
  if (!exporting) return false;
  setStatus("Export in progress — wait for it to finish.", "info");
  return true;
}

/**
 * Refuses Print/Export while a busy state owns the editor, so no preflight
 * dialog can open over a locked screen. Messages mirror the existing guards.
 */
function printExportGuard(): boolean {
  // Like the scope-switch refusal, these use the persistent "error" kind so
  // the reason does not auto-clear while the user is still looking for it.
  if (undoBusy) {
    setStatus("Restoring deleted records — wait for it to finish.", "error");
    return true;
  }
  if (propagationBusy) {
    setStatus("Updating setlist copies — wait for it to finish.", "error");
    return true;
  }
  if (exporting) {
    setStatus("Export in progress — wait for it to finish.", "error");
    return true;
  }
  if (backingUp) {
    setStatus("Backup in progress — wait for it to finish.", "error");
    return true;
  }
  if (restoring) {
    setStatus("Restore in progress — wait for it to finish.", "error");
    return true;
  }
  if (choiceDialogOpen) return true;
  return false;
}

/**
 * Locks item editing, meta inputs, and scope switching for the capture.
 * The exporter works from a snapshot taken before the lock, so edits made
 * after the capture restores and re-renders cannot tear it.
 */
function syncCaptureLock(locked: boolean): void {
  setlistArtistFilterSelect.disabled = locked;
  setlistSelect.disabled = locked;
  newSetlistButton.disabled = locked;
  newSetlistTemplateButton.disabled = locked;
  saveSetlistButton.disabled = locked;
  deleteSetlistButton.disabled = locked;
  duplicateSetlistButton.disabled = locked;
  splitSetlistButton.disabled = locked;
  titleInput.disabled = locked;
  venueInput.disabled = locked;
  dateInput.disabled = locked;
  targetRuntimeInput.disabled = locked;
  setlistFileUnderSelect.disabled = locked;
  addBreakButton.disabled = locked;
  logoFileInput.disabled = locked;
  logoRemoveButton.disabled = locked;
  logoResetButton.disabled = locked;
  logoWidthInput.disabled = locked;
  for (const radio of alignmentRadios) radio.disabled = locked;
  for (const [, input] of sheetOptionInputs) input.disabled = locked;
  for (const radio of pageModeRadios) radio.disabled = locked;
  // Unconditionally re-enabling Remove/Reset would contradict their own-logo
  // preconditions (Features 29/30); re-render their state from the draft.
  if (!locked) renderLogoControls();
}

/**
 * Feature 28 accepted-write lock. The choice dialog has already closed, so the
 * editor/cache/render phase needs its own lock: header/meta/logo/sheet options
 * and page mode reuse the export-capture lock, item fields become inert, and
 * print/export stay unavailable until the writes and re-renders finish.
 */
function syncPropagationLock(locked: boolean): void {
  syncCaptureLock(locked);
  itemList.inert = locked;
  if (locked) {
    closeExportMenu();
  }
  syncExportControls(locked);
}

/**
 * Non-blocking Print/Export preflight warnings computed from the current
 * draft (the same state the preview renders, saved or not). The fit warning
 * reuses the fit the preview hint already applied; it never re-measures.
 */
function buildPreflightWarnings(setlist: Setlist, vector = false): string[] {
  const warnings: string[] = [];
  const options = withSheetDefaults(setlist.sheet_options);
  const songs: Song[] = [];
  const zeroBreaks: BreakItem[] = [];
  for (const item of setlist.items) {
    if ("Song" in item) {
      songs.push(item.Song);
    } else if (item.Break.duration_secs === 0) {
      zeroBreaks.push(item.Break);
    }
  }

  if (setlist.items.length === 0) {
    warnings.push("The running order is empty.");
  }

  const songCounts = new Map<string, { title: string; count: number }>();
  for (const song of songs) {
    const entry = songCounts.get(song.id);
    if (entry) {
      entry.count += 1;
    } else {
      songCounts.set(song.id, { title: displaySongTitle(song), count: 1 });
    }
  }
  const duplicates = [...songCounts.values()].filter((entry) => entry.count > 1);
  if (duplicates.length > 0) {
    warnings.push(
      `${countLabel(duplicates.length, "song")} ${duplicates.length === 1 ? "appears" : "appear"} more than once: ` +
        `${dialogRecordNames(duplicates.map((entry) => `“${entry.title}” (${entry.count} times)`))}.`,
    );
  }

  // Unique song ids matching a predicate, titled from their first occurrence,
  // so a duplicated gig copy is only ever named once per warning.
  const matchingTitles = (matches: (song: Song) => boolean): string[] => {
    const ids = new Set<string>();
    for (const song of songs) {
      if (matches(song)) ids.add(song.id);
    }
    return [...ids].map((id) => songCounts.get(id)?.title ?? "Untitled song");
  };

  // Null-only like the sheet: a stored 0 renders "0:00", not the missing "—".
  if (options.show_duration) {
    const noDuration = matchingTitles((song) => song.duration_secs == null);
    if (noDuration.length > 0) {
      warnings.push(
        `${countLabel(noDuration.length, "song")} ${noDuration.length === 1 ? "has" : "have"} no duration: ` +
          `${dialogRecordNames(noDuration.map((title) => `“${title}”`))}.`,
      );
    }
  }

  if (options.show_key) {
    const noKey = matchingTitles((song) => !song.key?.trim());
    if (noKey.length > 0) {
      warnings.push(
        `${countLabel(noKey.length, "song")} ${noKey.length === 1 ? "has" : "have"} no key: ` +
          `${dialogRecordNames(noKey.map((title) => `“${title}”`))}.`,
      );
    }
  }

  if (zeroBreaks.length > 0) {
    const labeledNames: string[] = [];
    for (const breakItem of zeroBreaks) {
      const label = breakItem.label?.trim();
      if (label) labeledNames.push(`“${label}”`);
    }
    const names =
      labeledNames.length === zeroBreaks.length
        ? `: ${dialogRecordNames(labeledNames)}`
        : labeledNames.length > 0
          ? `, including ${dialogRecordNames(labeledNames)}`
          : "";
    warnings.push(
      `${countLabel(zeroBreaks.length, "break")} ${zeroBreaks.length === 1 ? "has" : "have"} ` +
        `a length of ${formatBreakDuration(0)}${names}.`,
    );
  }

  // Vector text paginates naturally regardless of page_mode, so the
  // raster Single-fit warnings do not apply to it.
  if (!vector && withPageModeDefaults(setlist.page_mode) === "Single") {
    const percent = Math.round(appliedSheetFit * 100);
    if (appliedSheetOverfull) {
      warnings.push(
        `Single-page fit is ${percent}% and the sheet is still overfull — content will be clipped; try multiple pages.`,
      );
    } else if (appliedSheetFit < LEGIBILITY_MIN_FIT) {
      warnings.push(
        `Single-page fit is ${percent}% — text may be too small to read (try multiple pages).`,
      );
    }
  }

  // Mirrors the summary's non-matching songs against the active scope.
  const scope = activeScopeArtist();
  if (scope) {
    const mismatches = matchingTitles(
      (song) => resolveArtistForSong(song, artists)?.id !== scope.id,
    );
    if (mismatches.length > 0) {
      warnings.push(
        `${countLabel(mismatches.length, "song")} ${mismatches.length === 1 ? "is" : "are"} not by ${artistLabel(scope)}: ` +
          `${dialogRecordNames(mismatches.map((title) => `“${title}”`))}.`,
      );
    }
  }

  return warnings;
}

/**
 * Shows the preflight warnings in the safe-default choice dialog: focus starts
 * on "Back to editor" and Escape/Enter keep the user in the editor. Resolves
 * true only for the explicit Print/Export anyway action; with no warnings it
 * resolves true without showing anything.
 */
function showPreflightDialog(action: "print" | "export", vector = false): Promise<boolean> {
  if (!current) return Promise.resolve(false);
  const warnings = buildPreflightWarnings(current, vector);
  if (warnings.length === 0) return Promise.resolve(true);

  const printing = action === "print";
  return showChoiceDialog({
    heading: `${printing ? "Before you print" : "Before you export"} — ${countLabel(warnings.length, "thing")} to check`,
    body: warnings,
    keepLabel: "Back to editor",
    confirmLabel: printing ? "Print anyway" : "Export anyway",
    restoreFocus: () => {
      (printing ? printButton : exportButton).focus();
    },
  });
}

async function printCurrent(): Promise<void> {
  if (!current || printExportGuard()) return;

  // Preflight runs before the dirty auto-save below, so going back from the
  // dialog leaves the draft exactly as it was.
  if (!(await showPreflightDialog("print"))) {
    setStatus("Print canceled.");
    return;
  }

  if (dirty && backendAvailable) {
    const saved = await saveCurrent();
    if (!saved) {
      const guidance = unfiledSaveGuidance("printing");
      if (guidance) setStatus(guidance, "error");
      return;
    }
  }

  renderSheet();
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
  window.print();
}

let exporting = false;

/**
 * Exports the current editor state (not the last saved copy). The exporter
 * reuses the rendered sheet, so the selected page mode and column options are
 * exactly what the preview shows. `window.print()` stays the text-sharp path.
 */
async function exportCurrent(format: ExportFormat): Promise<void> {
  if (!current || printExportGuard()) return;
  if (!backendAvailable) {
    setStatus("Local backend unavailable — export needs the desktop app.", "error");
    return;
  }

  // Preflight runs before the snapshot/lock below, so going back from the
  // dialog starts no capture and leaves the draft exactly as it was.
  if (!(await showPreflightDialog("export"))) {
    setStatus("Export canceled.");
    return;
  }

  // Make sure the preview DOM matches the editor state before rasterizing, then
  // lock it: export prep mutates the live sheet, and `renderSheet` ignores edits
  // until the finally block restores and re-renders.
  renderSheet();
  exporting = true;
  if (isExportMenuOpen()) closeExportMenu();
  // The exporter captures the tall sheet, which multiple mode normally hides
  // behind the frame stack. Reveal the source and hide the frames for the
  // capture; `renderSheet()` restores the framed preview in the finally block.
  sheetFrame.classList.remove("is-framed");
  syncExportControls(true);
  syncCaptureLock(true);
  setStatus(`Preparing ${format.toUpperCase()} export…`);

  // Snapshot the editor state up front so the capture cannot tear if a guarded
  // path is reached programmatically mid-raster.
  const snapshot = cloneSetlist(current);

  try {
    const outcome = await exportSetlist({
      sheet,
      setlist: snapshot,
      // Same file resolution as the preview; the exporter needs the stored
      // file name plus the setlist's printed width/alignment.
      logo: resolveSetlistLogo(snapshot, artists),
      format,
      openAfterExport: exportOpenAfterInput.checked,
    });

    if (outcome.status === "canceled") {
      setStatus("Export canceled.");
      return;
    }

    const logoNote = outcome.logoWarning
      ? ` The logo could not be read, so the export has no logo: ${outcome.logoWarning}`
      : "";
    const openNote = outcome.opened
      ? " Opened in the system viewer."
      : outcome.openError
        ? ` The file was saved, but it could not be opened: ${outcome.openError}`
        : "";
    setStatus(
      `Exported ${format.toUpperCase()}: ${baseName(outcome.path)}${logoNote}${openNote}`,
      outcome.openError || outcome.logoWarning ? "error" : "success",
    );
  } catch (error) {
    setStatus(`Export failed: ${describeError(error)}`, "error");
  } finally {
    exporting = false;
    syncExportControls(false);
    syncCaptureLock(false);
    renderScopePicker();
    // Export prep mutates the sheet's inline styles and table markup; a fresh
    // render restores the preview and re-applies the page-mode fit.
    renderSheet();
  }
}

/**
 * Opt-in vector PDF export (#54): mirrors `exportCurrent`'s preflight and
 * lock flow, but the backend typst renderer builds the PDF from the snapshot
 * — no sheet capture. Vector text always paginates naturally like Multiple
 * mode, whatever `page_mode` says; the success status states that.
 */
async function exportVectorCurrent(): Promise<void> {
  if (!current || printExportGuard()) return;
  if (!backendAvailable) {
    setStatus("Local backend unavailable — export needs the desktop app.", "error");
    return;
  }

  // SVG refusal before preflight/locks (exporter keeps the same guard as a
  // backstop): an SVG user must not click through warnings first.
  const resolvedLogo = resolveSetlistLogo(current, artists);
  if (resolvedLogo.file_name && /\.svg$/i.test(resolvedLogo.file_name)) {
    if (isExportMenuOpen()) closeExportMenu();
    setStatus(
      "SVG logos need the raster PDF export — use PDF instead of PDF (vector text).",
      "error",
    );
    return;
  }

  if (!(await showPreflightDialog("export", true))) {
    setStatus("Export canceled.");
    return;
  }

  renderSheet();
  exporting = true;
  if (isExportMenuOpen()) closeExportMenu();
  syncExportControls(true);
  syncCaptureLock(true);
  setStatus("Preparing PDF (vector text) export…");

  const snapshot = cloneSetlist(current);

  try {
    const outcome = await exportVectorPdf({
      setlist: snapshot,
      logo: resolveSetlistLogo(snapshot, artists),
      openAfterExport: exportOpenAfterInput.checked,
    });

    if (outcome.status === "canceled") {
      setStatus("Export canceled.");
      return;
    }

    const logoNote = outcome.logoWarning
      ? ` The logo could not be read, so the export has no logo: ${outcome.logoWarning}`
      : "";
    const openNote = outcome.opened
      ? " Opened in the system viewer."
      : outcome.openError
        ? ` The file was saved, but it could not be opened: ${outcome.openError}`
        : "";
    const divergenceNote =
      withPageModeDefaults(snapshot.page_mode) === "Single"
        ? " Vector text paginates like Multiple mode — Single-page fit is not applied."
        : "";
    setStatus(
      `Exported PDF (vector text): ${baseName(outcome.path)}${logoNote}${openNote}${divergenceNote}`,
      outcome.openError || outcome.logoWarning ? "error" : "success",
    );
  } catch (error) {
    setStatus(`Export failed: ${describeError(error)}`, "error");
  } finally {
    exporting = false;
    syncExportControls(false);
    syncCaptureLock(false);
    renderScopePicker();
    renderSheet();
  }
}

/**
 * Exports the current draft as plain text: a share copy, not paper, so there
 * is no preflight dialog and no save is forced. The snapshot is cloned before
 * the dialog await, and the usual export locks hold for the save/open flow.
 */
async function exportTextCurrent(): Promise<void> {
  if (!current || printExportGuard()) return;
  if (!backendAvailable) {
    setStatus("Local backend unavailable — export needs the desktop app.", "error");
    return;
  }

  const snapshot = cloneSetlist(current);
  exporting = true;
  if (isExportMenuOpen()) closeExportMenu();
  syncExportControls(true);
  syncCaptureLock(true);
  setStatus("Preparing TXT export…");

  try {
    const outcome = await exportSetlistText({
      setlist: snapshot,
      openAfterExport: exportOpenAfterInput.checked,
    });

    if (outcome.status === "canceled") {
      setStatus("Export canceled.");
      return;
    }

    const openNote = outcome.opened
      ? " Opened in the system viewer."
      : outcome.openError
        ? ` The file was saved, but it could not be opened: ${outcome.openError}`
        : "";
    setStatus(
      `Exported TXT: ${baseName(outcome.path)}${openNote}`,
      outcome.openError ? "error" : "success",
    );
  } catch (error) {
    setStatus(`Export failed: ${describeError(error)}`, "error");
  } finally {
    exporting = false;
    syncExportControls(false);
    syncCaptureLock(false);
    renderScopePicker();
  }
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

// ---------------------------------------------------------------------------
// Backup / restore
// ---------------------------------------------------------------------------

/**
 * Refuses backup/restore while a library write is in flight or an inline draft
 * (including a failed one) is open. This keeps stored-only snapshots from
 * silently omitting unsaved edits and prevents writes from landing after the
 * restore adopts its reloaded state.
 */
function libraryWriteGuard(action: string): string | null {
  if (undoBusy) {
    return "Restoring deleted records — wait for it to finish.";
  }
  if (propagationBusy) {
    return "Updating setlist copies — wait for it to finish.";
  }
  if (libraryWritesInFlight > 0) {
    return `Wait for the current library request to finish before ${action}.`;
  }
  const editor = libraryEditor;
  if (!editor) return null;
  const kind = editor.retryPending ? "failed edit" : "edit";
  if (editor.hiddenByFilter) {
    return `Clear the search or filter, then save or cancel the ${kind} for “${libraryEditorLabel(editor)}” before ${action}.`;
  }
  return `Save or cancel the ${kind} for “${libraryEditorLabel(editor)}” before ${action}.`;
}

/** True while the landing artist-edit form holds anything worth saving. */
function artistFormHasDraft(): boolean {
  const state = artistFormState;
  if (state.mode === "edit") return true;
  if (state.name.trim()) return true;
  if (state.logo.file_name) return true;
  if (state.transientLogos.size > 0) return true;
  return false;
}

/**
 * Backup/restore refuse the landing artist-edit draft too: the form is not
 * persisted until Save, so a snapshot must not silently omit a typed name or
 * staged logo (Feature 29 dropped the artist width/alignment checks — those
 * values are render-dead). Reopening the landing screen (Choose artist…) shows
 * the draft again. The landing create form gets the same treatment: a typed
 * name or staged logo blocks the snapshot while its request or logo import is
 * in flight.
 */
function libraryDraftGuard(action: "backing up" | "restoring"): string | null {
  if (artistBusy || landingBusy) {
    return `Wait for the current artist request to finish before ${action}.`;
  }
  if (artistLogoBusy || landingLogoBusy) {
    return `Artist logo import in progress — wait for it to finish before ${action}.`;
  }

  const libraryBlock = libraryWriteGuard(action);
  if (libraryBlock) return libraryBlock;

  if (artistFormHasDraft()) {
    const label = artistFormState.name.trim();
    if (artistFormState.mode === "edit") {
      return `Landing artist draft open — save or cancel the edit for “${label || "this artist"}” before ${action}.`;
    }
    if (label) {
      return `Landing artist draft open — save or cancel “${label}” before ${action}.`;
    }
    return `Landing artist draft open — save or cancel the new artist before ${action}.`;
  }

  const landingBlock = landingDraftGuard(action);
  if (landingBlock) return landingBlock;

  return null;
}

/** Typed name in the landing create form, if it is currently rendered. */
function landingTypedName(): string {
  const input = document.getElementById("landing-name");
  return input instanceof HTMLInputElement ? input.value.trim() : "";
}

/**
 * True while the landing create form holds anything worth saving: a typed
 * name or a staged logo. Runs only while the landing page is visible; leaving
 * it (by entering a scope or closing it) discards the staged files.
 */
function landingDraftGuard(action: "backing up" | "restoring"): string | null {
  if (!landingVisible) return null;

  const name = landingTypedName();
  if (name) {
    return `Landing artist draft open — create “${name}” before ${action}.`;
  }
  if (landingLogoFile || landingTransientLogos.size > 0) {
    return `Landing artist draft open — create the artist before ${action}.`;
  }
  return null;
}

/** Blocks row/Add actions while a backup, restore, or artist cleanup owns the library. */
function blockLibraryActionWhileBusy(): boolean {
  if (undoBusy) {
    setStatus("Restoring deleted records — wait for it to finish.", "info");
    return true;
  }
  if (propagationBusy) {
    setStatus("Updating setlist copies — wait for it to finish.", "info");
    return true;
  }
  if (artistDeleting) {
    setStatus("Artist delete in progress — wait for it to finish.", "info");
    return true;
  }
  if (restoring) {
    setStatus("Restore in progress — wait for it to finish.", "info");
    return true;
  }
  if (backingUp) {
    setStatus("Backup in progress — wait for it to finish.", "info");
    return true;
  }
  if (pasteBusy) {
    setStatus("Paste titles in progress — wait for it to finish.", "info");
    return true;
  }
  return false;
}

/** Short status for every guard that must defer to an accepted propagation phase. */
function blockDuringPropagation(): boolean {
  if (undoBusy) {
    setStatus("Restoring deleted records — wait for it to finish.", "info");
    return true;
  }
  if (!propagationBusy) return false;
  setStatus("Updating setlist copies — wait for it to finish.", "info");
  return true;
}

/**
 * Writes the whole library and every setlist to one versioned JSON file. Like
 * Print, it saves a dirty editor first so the backup matches what the user sees.
 * Library drafts must be saved or cancelled first so a backup never silently
 * omits an edit that is visible in the UI.
 */
async function backUpLibrary(): Promise<void> {
  if (enteringScope) return;
  if (exporting) {
    setStatus("Export in progress — wait for it to finish before backing up.", "info");
    return;
  }
  if (!ensureBackend() || restoring || backingUp) return;

  const libraryBlock = libraryDraftGuard("backing up");
  if (libraryBlock) {
    setStatus(libraryBlock, "error");
    return;
  }

  try {
    backingUp = true;
    syncAddSongControls();
    renderLanding();
    // Disable row actions for the whole snapshot read/write; handlers also
    // guard so keyboard/programmatic paths cannot mutate the library.
    renderLibrary();

    if (dirty) {
      const saved = await saveCurrent();
      if (!saved) {
        const guidance = unfiledSaveGuidance("backing up");
        if (guidance) setStatus(guidance, "error");
        return;
      }
    }

    const [backupArtists, backupSongs, backupSetlists] = await Promise.all([
      api.listArtists(),
      api.listSongs(),
      api.listSetlists(),
    ]);
    const outcome = await exportBackup({
      artists: backupArtists,
      songs: backupSongs,
      setlists: backupSetlists,
    });

    if (outcome.status === "canceled") {
      setStatus("Backup canceled.");
      return;
    }

    const backedUp = `Backed up ${countLabel(outcome.artists, "artist")}, ${countLabel(outcome.songs, "song")} and ${countLabel(outcome.setlists, "setlist")} to ${baseName(outcome.path)}.`;
    const embedded =
      outcome.logos > 0 ? ` ${countLabel(outcome.logos, "logo image")} embedded.` : "";
    if (outcome.skippedLogos.length > 0) {
      setStatus(
        `${backedUp}${embedded} ${countLabel(outcome.skippedLogos.length, "logo image")} skipped: ${summarizeRecords(outcome.skippedLogos)}.`,
        "warning",
      );
    } else {
      setStatus(`${backedUp}${embedded}`, "success", 10000);
    }
  } catch (error) {
    setStatus(`Backup failed: ${describeError(error)}`, "error");
  } finally {
    backingUp = false;
    syncAddSongControls();
    renderLanding();
    renderLibrary();
  }
}

function syncUndoRestoreButton(): void {
  undoRestoreButton.hidden = !restoreSnapshot;
}

/**
 * Captures the persisted caches as a schema-2 envelope before the first
 * restore write (#53 slice 3), offering a dialog-scoped file copy that is
 * encouraged but never required: cancel/failure keeps the in-memory
 * snapshot and never blocks the restore. Returns null only if capture itself
 * fails unexpectedly; the caller then proceeds without an Undo restore offer.
 */
async function captureRestoreSnapshot(): Promise<RestoreSnapshot | null> {
  try {
    const records = {
      artists: artists.map((artist) => ({ ...artist, logo: { ...artist.logo } })),
      songs: songs.map((song) => ({ ...song })),
      setlists: setlists.map(cloneSetlist),
    };
    const now = new Date();
    const { logos, skipped } = await collectBackupLogos(records);
    const envelope = createBackupEnvelope(records, logos, now);
    let savedPath: string | null = null;
    let saveFailed: string | null = null;
    try {
      const written = await writePreparedBackup(
        envelope,
        backupFileName(now, true),
        "Save pre-restore snapshot",
      );
      if (written.status === "saved") savedPath = written.path;
    } catch (error) {
      saveFailed = describeError(error);
    }
    const snapshot: RestoreSnapshot = {
      envelope,
      skippedLogos: skipped,
      savedPath,
      saveFailed,
    };
    restoreSnapshot = snapshot;
    syncUndoRestoreButton();
    return snapshot;
  } catch {
    restoreSnapshot = null;
    syncUndoRestoreButton();
    return null;
  }
}

function restoreSnapshotNote(snapshot: RestoreSnapshot): string {
  const where = snapshot.savedPath
    ? `saved to ${baseName(snapshot.savedPath)}`
    : snapshot.saveFailed
      ? `could not be saved (${snapshot.saveFailed}) and is kept for this session only`
      : "kept for this session only";
  const skipped =
    snapshot.skippedLogos.length > 0
      ? ` ${countLabel(snapshot.skippedLogos.length, "pre-restore snapshot logo image")} skipped: ${summarizeRecords(snapshot.skippedLogos)}.`
      : "";
  const fileNote = snapshot.savedPath
    ? " The saved file can be restored any time through Restore."
    : "";
  return (
    ` Pre-restore snapshot ${where}.${skipped}${fileNote}` +
    " Undo restore re-saves those IDs only — records created after the snapshot under new IDs are not deleted."
  );
}

interface BackupApplyResult {
  importedArtists: number;
  importedSongs: number;
  importedSetlists: number;
  failures: string[];
  logoFailures: string[];
}

/**
 * Shared restore write phase: imports referenced embedded logos first
 * (references rewritten to returned stored names), then saves artists →
 * songs → setlists with per-record reporting, reloads the caches, and —
 * after adoption — clears the Delete undo stack (slice 1 expiry).
 * The caller holds the `restoring` lock and reports the outcome.
 */
async function applyBackupEnvelope(
  envelope: BackupEnvelope,
  result: BackupApplyResult,
): Promise<void> {
  const embeddedLogos = referencedLogoFileNames(envelope).filter((name) =>
    Object.prototype.hasOwnProperty.call(envelope.logos, name),
  );
  // Parse already dropped invalid/oversized entries; a failed import (e.g.
  // corrupt image bytes) keeps the original file name, which may still
  // exist on this device.
  const renamedLogos = new Map<string, string>();
  for (const fileName of embeddedLogos) {
    try {
      const storedName = await api.importLogo(decodeBackupLogo(envelope.logos[fileName]), fileName);
      if (storedName !== fileName) renamedLogos.set(fileName, storedName);
    } catch (error) {
      result.logoFailures.push(`logo “${fileName}” (${describeError(error)})`);
    }
  }
  if (renamedLogos.size > 0) {
    for (const artist of envelope.artists) {
      const storedName = artist.logo.file_name
        ? renamedLogos.get(artist.logo.file_name)
        : undefined;
      if (storedName) artist.logo.file_name = storedName;
    }
    for (const setlist of envelope.setlists) {
      const storedName = setlist.logo.file_name
        ? renamedLogos.get(setlist.logo.file_name)
        : undefined;
      if (storedName) setlist.logo.file_name = storedName;
    }
  }

  for (const [index, artist] of envelope.artists.entries()) {
    try {
      await api.saveArtist(artist);
      result.importedArtists += 1;
    } catch (error) {
      result.failures.push(`artist ${index + 1} “${artist.name}” (${describeError(error)})`);
    }
  }

  for (const [index, song] of envelope.songs.entries()) {
    try {
      // Restore re-saves stored records as-is; unfiled ones pass through the
      // allowance so the envelope round-trips without a bulk import command.
      await api.saveSong(song, true);
      result.importedSongs += 1;
    } catch (error) {
      result.failures.push(`song ${index + 1} “${song.title}” (${describeError(error)})`);
    }
  }

  for (const [index, setlist] of envelope.setlists.entries()) {
    try {
      await api.saveSetlist(setlist, true);
      result.importedSetlists += 1;
    } catch (error) {
      result.failures.push(`setlist ${index + 1} “${setlist.title}” (${describeError(error)})`);
    }
  }

  const currentId = current?.id ?? null;
  const [loadedSongs, loadedArtists, loadedSetlists] = await Promise.all([
    api.listSongs(),
    api.listArtists(),
    api.listSetlists(),
  ]);
  pendingLogoRemovals.clear();
  clearLogoPreview();
  adoptLoadedState(loadedSongs, loadedArtists, loadedSetlists, currentId);
  // Adopted caches make every Delete-undo snapshot stale: expire the stack
  // only now, so its deferred logo removals are reference-checked against
  // the restored state.
  await clearSessionUndo();
  renderAll();
  if (backendAvailable) {
    await loadLogoForCurrent();
  }
  fitPreview();
}

/** Re-restores the held pre-restore snapshot through the normal write phase. */
async function undoRestore(): Promise<void> {
  const snapshot = restoreSnapshot;
  if (!snapshot || restoring || backingUp || enteringScope) return;
  if (exporting) {
    setStatus("Export in progress — wait for it to finish before restoring.", "info");
    return;
  }
  if (!ensureBackend()) return;

  const libraryBlock = libraryDraftGuard("restoring");
  if (libraryBlock) {
    setStatus(libraryBlock, "error");
    return;
  }
  if (dirty && !(await confirmDiscard())) {
    setStatus("Undo restore canceled.");
    return;
  }
  const lateLibraryBlock = libraryDraftGuard("restoring");
  if (lateLibraryBlock) {
    setStatus(lateLibraryBlock, "error");
    return;
  }
  if (restoreSnapshot !== snapshot) return;

  const result: BackupApplyResult = {
    importedArtists: 0,
    importedSongs: 0,
    importedSetlists: 0,
    failures: [],
    logoFailures: [],
  };
  try {
    restoring = true;
    syncAddSongControls();
    renderLanding();
    renderLibrary();

    await applyBackupEnvelope(snapshot.envelope, result);

    // Using the snapshot consumes it (no redo); a file copy stays restorable
    // through the normal Restore flow at any time.
    if (restoreSnapshot === snapshot) {
      restoreSnapshot = null;
      syncUndoRestoreButton();
    }
    const summary =
      `Undid restore: re-restored ${countLabel(result.importedArtists, "artist")}, ` +
      `${countLabel(result.importedSongs, "song")} and ${countLabel(result.importedSetlists, "setlist")} ` +
      "from the pre-restore snapshot. Records created after the snapshot under new IDs were not deleted.";
    const problems = [
      result.failures.length > 0
        ? `${countLabel(result.failures.length, "record")} rejected: ${summarizeRecords(result.failures)}`
        : null,
      result.logoFailures.length > 0
        ? `${countLabel(result.logoFailures.length, "logo image")} skipped: ${summarizeRecords(result.logoFailures)}`
        : null,
    ].filter((part): part is string => Boolean(part));
    const snapshotNote = snapshot
      ? restoreSnapshotNote(snapshot)
      : " Pre-restore snapshot unavailable — Undo restore is not available for this restore.";
    if (problems.length === 0) {
      setStatus(`${summary}${snapshotNote}`, "success", 10000);
    } else {
      setStatus(`${summary}${snapshotNote} ${problems.join(" ")}`, "error");
    }
  } catch (error) {
    const kept =
      restoreSnapshot === snapshot ? " Pre-restore snapshot kept — use Undo restore to retry." : "";
    setStatus(
      `Undo restore failed after ${countLabel(result.importedArtists + result.importedSongs + result.importedSetlists, "record")}: ${describeError(error)}${kept}`,
      "error",
    );
  } finally {
    restoring = false;
    syncAddSongControls();
    renderLanding();
    renderLibrary();
    syncUndoRestoreButton();
  }
}

/**
 * Restores a backup by re-saving each record through the normal commands, so
 * Rust validation stays authoritative. Records with the same IDs are
 * overwritten; nothing is deleted. Malformed records are skipped and reported.
 */
async function restoreLibrary(): Promise<void> {
  if (enteringScope) return;
  if (exporting) {
    setStatus("Export in progress — wait for it to finish before restoring.", "info");
    return;
  }
  if (!ensureBackend() || restoring || backingUp) return;

  const libraryBlock = libraryDraftGuard("restoring");
  if (libraryBlock) {
    setStatus(libraryBlock, "error");
    return;
  }

  const picked = await readBackupFile().catch((error: unknown) => {
    setStatus(`Restore failed: ${describeError(error)}`, "error");
    return null;
  });
  if (!picked) return;

  if (picked.status === "canceled") {
    setStatus("Restore canceled.");
    return;
  }

  const { envelope, skipped, skippedLogos } = picked.backup;
  if (envelope.songs.length + envelope.artists.length + envelope.setlists.length === 0) {
    const dropped = [...skipped, ...skippedLogos];
    const reason = dropped.length > 0 ? ` All records were malformed or skipped: ${summarizeRecords(dropped)}.` : "";
    setStatus(`No restorable records in ${baseName(picked.path)}.${reason}`, "error");
    return;
  }

  const skippedNote =
    skipped.length > 0
      ? `\n\n${countLabel(skipped.length, "malformed record")} will be skipped: ${summarizeRecords(skipped)}.`
      : "";
  const skippedLogoNote =
    skippedLogos.length > 0
      ? `\n\n${countLabel(skippedLogos.length, "embedded logo image")} will be skipped: ${summarizeRecords(skippedLogos)}.`
      : "";
  const referencedLogos = referencedLogoFileNames(envelope);
  const embeddedLogos = referencedLogos.filter((name) =>
    Object.prototype.hasOwnProperty.call(envelope.logos, name),
  );
  const logoNote =
    embeddedLogos.length > 0
      ? "Embedded logo images are imported first; any that fail keep their original file name. "
      : referencedLogos.length > 0
        ? "Logo images are not embedded in this backup — re-import any missing logos afterwards. "
        : "";
  const confirmed = await showConfirmDialog({
    heading: "Restore backup?",
    message:
      `Restore ${countLabel(envelope.artists.length, "artist")}, ${countLabel(envelope.songs.length, "song")} and ${countLabel(envelope.setlists.length, "setlist")} from ${baseName(picked.path)}?\n\n` +
      "Existing records with the same IDs are overwritten; nothing else is deleted. " +
      "Artists are restored first so song and setlist assignments resolve immediately. " +
      logoNote +
      skippedNote +
      skippedLogoNote,
    confirmLabel: "Restore",
    destructive: true,
  });
  if (!confirmed) {
    setStatus("Restore canceled.");
    return;
  }

  if (dirty && !(await confirmDiscard())) {
    setStatus("Restore canceled.");
    return;
  }

  const lateLibraryBlock = libraryDraftGuard("restoring");
  if (lateLibraryBlock) {
    setStatus(lateLibraryBlock, "error");
    return;
  }

  const result: BackupApplyResult = {
    importedArtists: 0,
    importedSongs: 0,
    importedSetlists: 0,
    failures: [],
    logoFailures: [],
  };
  let snapshot: RestoreSnapshot | null = null;

  try {
    restoring = true;
    syncAddSongControls();
    renderLanding();
    // Row controls are guarded in their handlers; this render applies the visual
    // disabled state without touching any draft (none can be open here).
    renderLibrary();

    // Capture the persisted pre-restore state before the first logo import
    // or record save; a cancelled/failed file copy never blocks the restore.
    snapshot = await captureRestoreSnapshot();

    await applyBackupEnvelope(envelope, result);

    const summary = `Restored ${countLabel(result.importedArtists, "artist")}, ${countLabel(result.importedSongs, "song")} and ${countLabel(result.importedSetlists, "setlist")} from ${baseName(picked.path)}.`;
    const logoProblems = [...skippedLogos, ...result.logoFailures];
    const problems = [
      result.failures.length > 0
        ? `${countLabel(result.failures.length, "record")} rejected: ${summarizeRecords(result.failures)}`
        : null,
      skipped.length > 0
        ? `${countLabel(skipped.length, "malformed record")} skipped: ${summarizeRecords(skipped)}`
        : null,
      logoProblems.length > 0
        ? `${countLabel(logoProblems.length, "logo image")} skipped: ${summarizeRecords(logoProblems)}`
        : null,
    ].filter((part): part is string => Boolean(part));

    const snapshotNote = snapshot
      ? restoreSnapshotNote(snapshot)
      : " Pre-restore snapshot unavailable — Undo restore is not available for this restore.";
    if (problems.length === 0) {
      setStatus(`${summary}${snapshotNote}`, "success", 10000);
    } else {
      setStatus(`${summary}${snapshotNote} ${problems.join(" ")}`, "error");
    }
  } catch (error) {
    const kept = snapshot ? " Pre-restore snapshot kept — use Undo restore to retry." : "";
    setStatus(
      `Restore failed after ${countLabel(result.importedArtists + result.importedSongs + result.importedSetlists, "record")}: ${describeError(error)}${kept}`,
      "error",
    );
  } finally {
    restoring = false;
    syncAddSongControls();
    renderLanding();
    renderLibrary();
    syncUndoRestoreButton();
  }
}

function countLabel(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

function summarizeRecords(records: string[], limit = 3): string {
  const head = records.slice(0, limit).join("; ");
  return records.length > limit ? `${head}; +${records.length - limit} more` : head;
}

/** Dialog bodies use commas; status summaries keep the existing semicolons. */
function dialogRecordNames(records: string[], limit = 3): string {
  const head = records.slice(0, limit).join(", ");
  return records.length > limit ? `${head}, +${records.length - limit} more` : head;
}

function displaySongTitle(song: Pick<Song, "title">): string {
  return song.title.trim() || "Untitled song";
}

function displaySetlistTitle(setlist: Pick<Setlist, "title">): string {
  return setlist.title.trim() || "Untitled setlist";
}

type SongDataField =
  | "title"
  | "bpm"
  | "key"
  | "tuning"
  | "capo"
  | "duration_secs"
  | "notes";

const SONG_DATA_FIELDS: readonly SongDataField[] = [
  "title",
  "bpm",
  "key",
  "tuning",
  "capo",
  "duration_secs",
  "notes",
];

const SONG_DATA_FIELD_LABELS: Record<SongDataField, string> = {
  title: "title",
  bpm: "BPM",
  key: "key",
  tuning: "tuning",
  capo: "capo",
  duration_secs: "duration",
  notes: "comment",
};

/**
 * Compares one propagated song-data field. Artist text and `artist_id` are
 * deliberately excluded: artist identity changes are out of scope in both
 * directions, so an artist-only edit never opens a dialog.
 */
function songFieldDiffers(left: Song, right: Song, field: SongDataField): boolean {
  switch (field) {
    case "title":
      return left.title.trim() !== right.title.trim();
    case "bpm":
      return left.bpm !== right.bpm;
    case "key":
      return (left.key ?? "") !== (right.key ?? "");
    case "tuning":
      return (left.tuning ?? "") !== (right.tuning ?? "");
    case "capo":
      return (left.capo ?? "") !== (right.capo ?? "");
    case "duration_secs":
      return left.duration_secs !== right.duration_secs;
    case "notes":
      return (left.notes ?? "") !== (right.notes ?? "");
  }
}

function songDataDiffers(left: Song, right: Song): boolean {
  return SONG_DATA_FIELDS.some((field) => songFieldDiffers(left, right, field));
}

function changedSongDataFields(left: Song, right: Song): SongDataField[] {
  return SONG_DATA_FIELDS.filter((field) => songFieldDiffers(left, right, field));
}

function formatSongFieldList(fields: SongDataField[]): string {
  const labels = fields.map((field) => SONG_DATA_FIELD_LABELS[field]);
  if (labels.length <= 1) return labels[0] ?? "";
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
}

interface ChoiceDialogOptions {
  heading: string;
  /** A paragraph, or one list item per warning line. */
  body: string | string[];
  keepLabel: string;
  confirmLabel: string;
  /** Styles the confirm action as destructive (outline danger) instead of plain. */
  destructive?: boolean;
  /** Restores focus to the originating/stable control once the modal is gone. */
  restoreFocus: () => void;
}

/**
 * Feature 28's reusable safe-default modal (Feature 30 reuses this pattern).
 * The Keep action owns initial focus and Enter/Escape; the confirm action needs
 * an explicit Tab/click. Background chrome and a visible landing overlay are
 * inert while open, and the dialog is appended outside both so Tab stays inside.
 */
function showChoiceDialog(options: ChoiceDialogOptions): Promise<boolean> {
  if (choiceDialogOpen) return Promise.resolve(false);
  choiceDialogOpen = true;

  const titleId = "choice-dialog-title";
  const bodyId = "choice-dialog-body";
  const overlay = el("div", "choice-overlay");
  const dialog = el("div", "choice-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", titleId);
  dialog.setAttribute("aria-describedby", bodyId);

  const heading = el("h2", undefined, options.heading);
  heading.id = titleId;
  let body: HTMLElement;
  if (Array.isArray(options.body)) {
    body = el("ul", "choice-dialog-list");
    body.append(...options.body.map((line) => el("li", undefined, line)));
  } else {
    body = el("p", "choice-dialog-body", options.body);
  }
  body.id = bodyId;
  const actions = el("div", "choice-dialog-actions");
  const keepButton = el("button", "btn btn-primary", options.keepLabel);
  keepButton.type = "button";
  const confirmButton = el(
    "button",
    options.destructive ? "btn btn-danger" : "btn",
    options.confirmLabel,
  );
  confirmButton.type = "button";
  actions.append(keepButton, confirmButton);
  dialog.append(heading, body, actions);
  overlay.append(dialog);

  for (const node of document.querySelectorAll(".app-shell > header, .app-shell > main")) {
    node.setAttribute("inert", "");
  }
  if (landingVisible) landingOverlay.setAttribute("inert", "");
  document.body.append(overlay);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let confirmedResult = false;

    const finish = (): void => {
      choiceDialogOpen = false;
      document.removeEventListener("keydown", handleKeydown);
      document.removeEventListener("focusin", handleFocusIn);
      overlay.remove();
      landingOverlay.removeAttribute("inert");
      // Restores the normal header/main state; when the landing overlay is
      // still visible it keeps them inert.
      syncLandingInert();
      try {
        options.restoreFocus();
      } finally {
        resolve(confirmedResult);
      }
    };

    const settle = (confirmed: boolean): void => {
      if (settled) return;
      settled = true;
      confirmedResult = confirmed;
      overlay.classList.add("is-closing");

      const reducedMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.setTimeout(finish, reducedMotion ? 0 : 110);
    };

    const handleKeydown = (event: KeyboardEvent): void => {
      if (settled) return;
      if (event.key === "Escape") {
        event.preventDefault();
        settle(false);
        return;
      }
      if (event.key === "Enter") {
        // Enter on the focused confirm button is the explicit activation path;
        // everywhere else it keeps the safe default.
        if (document.activeElement === confirmButton) return;
        event.preventDefault();
        settle(false);
        return;
      }
      if (event.key !== "Tab") return;
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === keepButton || !dialog.contains(active)) {
          event.preventDefault();
          confirmButton.focus();
        }
      } else if (active === confirmButton || !dialog.contains(active)) {
        event.preventDefault();
        keepButton.focus();
      }
    };

    const handleFocusIn = (event: FocusEvent): void => {
      if (settled) return;
      if (event.target instanceof Node && overlay.contains(event.target)) return;
      keepButton.focus();
    };

    keepButton.addEventListener("click", () => settle(false));
    confirmButton.addEventListener("click", () => settle(true));
    // No backdrop close: a backdrop press only keeps focus inside the dialog.
    overlay.addEventListener("pointerdown", (event) => {
      if (event.target !== overlay) return;
      event.preventDefault();
      keepButton.focus();
    });
    document.addEventListener("keydown", handleKeydown);
    document.addEventListener("focusin", handleFocusIn);

    keepButton.focus();
  });
}

interface ConfirmDialogOptions {
  heading: string;
  /** Verbatim legacy `window.confirm` copy, rendered as the dialog body. */
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  /** Defaults to restoring focus to the control focused when the dialog opened. */
  restoreFocus?: () => void;
}

/**
 * Issue #41: the confirm prompt for destructive/confirm-gated actions, on the
 * `showChoiceDialog` machinery (inert background, focus trap, safe **Cancel**
 * focused, Escape/Enter-on-Cancel cancel, focus restored on close). Native
 * `window.confirm` is never used: its focus/announcement behaviour cannot be
 * verified in the desktop webviews and it breaks the house dialog pattern.
 */
function showConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  return showChoiceDialog({
    heading: options.heading,
    body: options.message,
    keepLabel: "Cancel",
    confirmLabel: options.confirmLabel,
    destructive: options.destructive,
    restoreFocus:
      options.restoreFocus ??
      (() => {
        if (previousFocus?.isConnected) previousFocus.focus();
      }),
  });
}

interface SetlistCopyPlan {
  targets: Setlist[];
  skipped: Setlist | null;
}

function setlistHasDifferingCopy(setlist: Setlist, song: Song): boolean {
  return setlist.items.some(
    (item) => "Song" in item && item.Song.id === song.id && songDataDiffers(item.Song, song),
  );
}

/**
 * Library→setlist opposite copies in the active artist scope. The open dirty
 * setlist is reported separately and never written; a clean current setlist is
 * a normal target because it lives in the cache. Legacy-text/unfiled/dangling
 * library songs never offer even when they resolve into the active scope.
 */
function planLibrarySongPropagation(song: Song): SetlistCopyPlan {
  if (!activeScopeArtist() || !songInScope(song)) return { targets: [], skipped: null };
  if (!findArtistById(artists, normalizeArtistId(song.artist_id))) {
    return { targets: [], skipped: null };
  }

  const dirtyCurrentId =
    dirty && current && setlists.some((setlist) => setlist.id === current?.id)
      ? current.id
      : null;
  const targets: Setlist[] = [];
  let skipped: Setlist | null = null;

  for (const setlist of setlists) {
    if (!setlistInScope(setlist) || !setlistHasDifferingCopy(setlist, song)) continue;
    if (setlist.id === dirtyCurrentId && current) {
      skipped = current;
    } else {
      targets.push(setlist);
    }
  }
  return { targets, skipped };
}

/**
 * Library→setlist guard matrix. `currentLibrarySave` accounts for this save
 * already being counted in `libraryWritesInFlight`; the offer is allowed while
 * that one own request is still finishing.
 */
function propagationBlockMessage(title: string, currentLibrarySave: boolean): string | null {
  if (exporting) {
    return `Export in progress — “${title}” saved here only. Re-apply the change after export if needed.`;
  }
  const libraryBusy = currentLibrarySave
    ? libraryWritesInFlight > 1
    : libraryWritesInFlight > 0;
  if (
    libraryBusy ||
    backingUp ||
    restoring ||
    artistDeleting ||
    artistBusy ||
    landingBusy ||
    artistLogoBusy ||
    landingLogoBusy
  ) {
    return `“${title}” saved here only. Finish the current library/artist request, then re-edit to propagate.`;
  }
  return null;
}

interface SetlistWriteOutcome {
  updated: number;
  failures: Array<{ title: string; error: string }>;
  skipped: string[];
}

/** Replaces every matching item snapshot in each clean target, with per-target reporting. */
async function applyLibrarySongToSetlists(
  song: Song,
  targets: Setlist[],
): Promise<SetlistWriteOutcome> {
  const failures: Array<{ title: string; error: string }> = [];
  const skipped: string[] = [];
  let updated = 0;

  for (const target of targets) {
    const liveTarget = setlists.find((setlist) => setlist.id === target.id);
    if (
      !liveTarget ||
      liveTarget !== target ||
      liveTarget.updated_at !== target.updated_at
    ) {
      skipped.push(displaySetlistTitle(target));
      continue;
    }

    const targetWasCurrent =
      !dirty &&
      current?.id === target.id &&
      current.updated_at === target.updated_at;
    const items: SetlistItem[] = target.items.map((item) =>
      "Song" in item && item.Song.id === song.id ? { Song: { ...song } } : item,
    );
    try {
      const saved = await api.saveSetlist({ ...target, items });
      updated += 1;
      const index = setlists.findIndex((setlist) => setlist.id === saved.id);
      // A newer cache entry that appeared during the write wins; never
      // resurrect a deleted setlist or clobber a concurrent edit.
      if (index >= 0 && setlists[index] === target) {
        setlists[index] = cloneSetlist(saved);
        if (targetWasCurrent && !dirty && current?.id === saved.id) {
          current = cloneSetlist(saved);
        }
      }
    } catch (error) {
      failures.push({ title: displaySetlistTitle(target), error: describeError(error) });
    }
  }

  return { updated, failures, skipped };
}

interface SetlistSongPropagationOffer {
  itemSong: Song;
  index: number;
  fields: SongDataField[];
}

function setlistItemSummary(index: number): HTMLElement | null {
  return itemList.querySelector<HTMLElement>(
    `li.item-row[data-index="${index}"] summary`,
  );
}

function focusSetlistItemSummary(index: number): void {
  const summary = setlistItemSummary(index);
  if (summary) {
    summary.focus();
  } else {
    saveSetlistButton.focus();
  }
}

/**
 * Setlist→library offers: one per unique Song.id whose saved snapshot changed
 * one of the propagated data fields against the pre-save cache (or the library
 * song for a new item/setlist). Artist text/id are ignored, and the library
 * song must be filed.
 */
function planSetlistSongPropagation(
  previousSetlist: Setlist | null,
  savedSetlist: Setlist,
): SetlistSongPropagationOffer[] {
  const offeredIds = new Set<string>();
  const offers: SetlistSongPropagationOffer[] = [];

  savedSetlist.items.forEach((item, index) => {
    if (!("Song" in item)) return;
    const itemSong = item.Song;
    if (offeredIds.has(itemSong.id)) return;

    const librarySong = songs.find((song) => song.id === itemSong.id);
    if (!librarySong || !songInScope(librarySong)) return;
    if (!findArtistById(artists, normalizeArtistId(librarySong.artist_id))) return;

    const previousSong =
      previousSetlist?.items.find(
        (previousItem): previousItem is { Song: Song } =>
          "Song" in previousItem && previousItem.Song.id === itemSong.id,
      )?.Song ?? null;
    const changedFields = changedSongDataFields(itemSong, previousSong ?? librarySong);
    if (changedFields.length === 0) return;

    const effectiveFields = changedFields.filter((field) =>
      songFieldDiffers(librarySong, itemSong, field),
    );
    if (effectiveFields.length === 0) return;

    offeredIds.add(itemSong.id);
    offers.push({ itemSong, index, fields: effectiveFields });
  });

  return offers;
}

/** Copies only the selected data fields; artist text/id stay the library's. */
function applySongDataFields(target: Song, source: Song, fields: SongDataField[]): Song {
  const updated = { ...target };
  for (const field of fields) {
    switch (field) {
      case "title":
        updated.title = source.title;
        break;
      case "bpm":
        updated.bpm = source.bpm;
        break;
      case "key":
        updated.key = source.key;
        break;
      case "tuning":
        updated.tuning = source.tuning;
        break;
      case "capo":
        updated.capo = source.capo;
        break;
      case "duration_secs":
        updated.duration_secs = source.duration_secs;
        break;
      case "notes":
        updated.notes = source.notes;
        break;
    }
  }
  return updated;
}

function setlistPropagationBlockMessage(): string | null {
  if (exporting) {
    return "Export in progress — setlist saved. Re-edit the item after export if needed.";
  }
  if (
    backingUp ||
    restoring ||
    artistDeleting ||
    artistBusy ||
    landingBusy ||
    artistLogoBusy ||
    landingLogoBusy ||
    libraryWritesInFlight > 0
  ) {
    return "Setlist saved. Finish the current library/artist request, then re-edit the item and save again to update the library.";
  }
  if (libraryEditor) {
    return `Setlist saved. Save or cancel the library edit for “${libraryEditorLabel(libraryEditor)}” first, then re-edit the item and save again to update the library.`;
  }
  return null;
}

/**
 * One explicit setlist Save may offer several changed songs sequentially. Each
 * accepted write locks the editor/caches, writes only the changed data fields
 * onto the filed library song, and focuses the item summary afterwards.
 */
async function offerSetlistSongPropagation(
  previousSetlist: Setlist | null,
  savedSetlist: Setlist,
): Promise<void> {
  if (!activeScopeArtist() || !setlistInScope(savedSetlist)) return;

  const offers = planSetlistSongPropagation(previousSetlist, savedSetlist);
  if (offers.length === 0) return;

  const blocked = setlistPropagationBlockMessage();
  if (blocked) {
    setStatus(blocked, "info");
    saveSetlistButton.focus();
    return;
  }

  const setlistName = displaySetlistTitle(savedSetlist);
  const failures: Array<{ title: string; error: string }> = [];

  for (const offer of offers) {
    const title = displaySongTitle(offer.itemSong);
    const restoreOfferFocus = (): void => {
      focusSetlistItemSummary(offer.index);
    };

    try {
      const confirmed = await showChoiceDialog({
        heading: "Update the library song too?",
        body:
          `You changed “${title}” in “${setlistName}”. The library copy is different. ` +
          `Updating replaces its ${formatSongFieldList(offer.fields)} with this setlist's copy ` +
          `and changes every future setlist that adds this song.`,
        keepLabel: "Keep library unchanged",
        confirmLabel: "Update library",
        restoreFocus: restoreOfferFocus,
      });

      if (!confirmed) {
        setStatus(
          `Kept library “${title}” unchanged. Only “${setlistName}” uses the new version.`,
          "info",
        );
        restoreOfferFocus();
        continue;
      }

      const lateBlock = setlistPropagationBlockMessage();
      if (lateBlock) {
        setStatus(lateBlock, "info");
        restoreOfferFocus();
        return;
      }

      const liveLibrarySong = songs.find((song) => song.id === offer.itemSong.id);
      if (
        !liveLibrarySong ||
        !findArtistById(artists, normalizeArtistId(liveLibrarySong.artist_id))
      ) {
        failures.push({ title, error: "the library song is no longer available" });
        restoreOfferFocus();
        continue;
      }

      propagationBusy = true;
      libraryWritesInFlight += 1;
      try {
        syncPropagationLock(true);
        const saved = await api.saveSong(
          applySongDataFields(liveLibrarySong, offer.itemSong, offer.fields),
        );
        const index = songs.findIndex((song) => song.id === saved.id);
        if (index >= 0) {
          songs[index] = saved;
        } else {
          songs.push(saved);
        }
        sortSongsByTitle();
        renderLanding();
        renderLibrary();
        renderSheet();
        // Re-assert the lock after renders: logo/row renderers may otherwise
        // re-enable their own controls mid-phase.
        syncPropagationLock(true);
        setStatus(
          `Updated library “${saved.title}”. Future setlists will use the new version.`,
          "success",
        );
      } catch (error) {
        failures.push({ title, error: describeError(error) });
      } finally {
        libraryWritesInFlight -= 1;
        // Clear the flag before unlocking: `renderLogoControls()` reads it, so
        // the release render must see the lock as already gone.
        propagationBusy = false;
        syncPropagationLock(false);
        if (isPageFocusLost()) restoreOfferFocus();
      }
    } catch (error) {
      setStatus(
        `Could not complete the library update for “${title}”: ${describeError(error)}.`,
        "error",
      );
      restoreOfferFocus();
      return;
    }
  }

  if (failures.length > 0) {
    const details = failures
      .map((failure) => `“${failure.title}” (${failure.error})`)
      .join("; ");
    setStatus(
      `Could not update the library for ${details}. The setlist is saved; edit the library copy directly or change the item again to retry.`,
      "error",
    );
  }
}

/**
 * True for a never-persisted, completely untouched blank draft (including New
 * and empty-scope drafts). Switching away or unloading it loses no user work.
 */
function isPristineBlankDraft(setlist: Setlist | null): boolean {
  if (!setlist) return false;
  if (setlists.some((entry) => entry.id === setlist.id)) return false;
  const options = withSheetDefaults(setlist.sheet_options);
  const title = setlist.title.trim();
  return (
    (title === "" || title === "Untitled setlist") &&
    !setlist.venue?.trim() &&
    !setlist.date &&
    setlist.items.length === 0 &&
    setlist.logo.file_name === null &&
    !setlistLogoBusy &&
    !logoPreviewIsLocal &&
    pendingLogoRemovals.size === 0 &&
    setlist.logo.width_mm === DEFAULT_LOGO_WIDTH_MM &&
    setlist.logo.alignment === "Center" &&
    options.show_key &&
    options.show_tuning &&
    options.show_tempo &&
    options.show_duration &&
    options.show_comment &&
    withPageModeDefaults(setlist.page_mode) === DEFAULT_PAGE_MODE &&
    normalizeTargetRuntimeSecs(setlist.target_runtime_secs) === null &&
    normalizeArtistId(setlist.artist_id) === (activeScopeArtist()?.id ?? null)
  );
}

async function confirmDiscard(): Promise<boolean> {
  if (!dirty) return true;
  if (isPristineBlankDraft(current)) return true;
  return showConfirmDialog({
    heading: "Discard changes?",
    message: "Discard unsaved changes to this setlist?",
    confirmLabel: "Discard",
    destructive: true,
  });
}

/**
 * Names the filing next step when a dirty auto-save fails on the artist
 * check (backup, print, duplicate, split). Only substitutes when the save
 * error is the artist check — every other failure keeps `saveCurrent`'s own
 * accurate message.
 */
function unfiledSaveGuidance(action: "backing up" | "printing" | "duplicating" | "splitting"): string | null {
  if (!current) return null;
  if (!lastSaveError || !/has no artist/.test(lastSaveError)) return null;
  if (findArtistById(artists, normalizeArtistId(current.artist_id))) return null;
  const title = current.title.trim() || "Untitled setlist";
  const verb = action === "splitting" ? "split" : action;
  return `“${title}” has no artist — open the Unfiled scope or use File under… to file it, or discard the draft, then ${verb} again.`;
}

/**
 * True while leaving the page could lose work: a dirty setlist, a pending
 * propagation choice or accepted write, an open library song draft, an open
 * landing artist draft, a typed-but-uncreated landing artist, or pasted titles
 * not yet added (including a preview awaiting confirmation). `beforeunload`
 * covers all of them, not just the setlist.
 */
function hasUnsavedWork(): boolean {
  if (dirty && !isPristineBlankDraft(current)) return true;
  if (choiceDialogOpen) return true;
  if (propagationBusy) return true;
  // Only an in-flight undo counts; an idle entry is not unsaved work.
  if (undoBusy) return true;
  if (pendingPaste) return true;
  if (pasteTitles.value.trim()) return true;
  // A retained old artist image awaiting an Edit-time Keep/Follow retry.
  if (pendingArtistLogoPins.size > 0) return true;
  if (libraryEditor) return true;
  if (artistFormHasDraft()) return true;
  if (landingVisible && (landingTypedName() || landingLogoFile || landingTransientLogos.size > 0)) {
    return true;
  }
  return false;
}

function sortSetlists(): void {
  setlists.sort((left, right) => {
    const byUpdate = Date.parse(right.updated_at) - Date.parse(left.updated_at);
    if (Number.isFinite(byUpdate) && byUpdate !== 0) {
      return byUpdate;
    }
    return left.title.localeCompare(right.title);
  });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderAll(): void {
  ensureValidScope();
  renderScopePicker();
  renderSetlistSelect();
  renderMeta();
  renderFileUnder();
  renderLogoControls();
  renderSheetOptions();
  renderPageModeControls();
  renderItems();
  renderNewSongArtistOptions();
  renderLibrary();
  renderLanding();
  renderSheet();
}

/**
 * Drops a scope that no longer resolves (artist deleted on another device or
 * by restore) back to the landing page. Runs at the top of every `renderAll`
 * so no render ever targets a stale artist.
 */
function ensureValidScope(): void {
  if (
    activeArtistId !== null &&
    activeArtistId !== UNFILED_SCOPE &&
    !artists.some((artist) => artist.id === activeArtistId)
  ) {
    activeArtistId = null;
    landingVisible = true;
  }
}

/**
 * The live artist record behind an artist scope, or null for the Unfiled
 * scope and the landing page.
 */
function activeScopeArtist(): Artist | null {
  if (!activeArtistId || activeArtistId === UNFILED_SCOPE) return null;
  return findArtistById(artists, activeArtistId);
}

/** True while the workspace shows the Unfiled bucket. */
function isUnfiledScope(): boolean {
  return activeArtistId === UNFILED_SCOPE;
}

/**
 * Songs in the Unfiled bucket: no record by id and no legacy-text match
 * against a live record. Everything else belongs to its resolved artist.
 */
function unfiledSongs(): Song[] {
  return songs.filter((song) => resolveArtistForSong(song, artists) === null);
}

/**
 * Setlists in the Unfiled bucket: no artist id, or an id with no live
 * record. Setlists have no legacy text, so only the id decides.
 */
function unfiledSetlists(): Setlist[] {
  return setlists.filter(
    (setlist) => !findArtistById(artists, normalizeArtistId(setlist.artist_id)),
  );
}

/** Total Unfiled records, for the picker label and the landing entry. */
function unfiledCount(): number {
  return unfiledSongs().length + unfiledSetlists().length;
}

/** True when a song belongs in the active scope. */
function songInScope(song: Song): boolean {
  if (isUnfiledScope()) return resolveArtistForSong(song, artists) === null;
  const scope = activeScopeArtist();
  if (!scope) return true;
  return resolveArtistForSong(song, artists)?.id === scope.id;
}

/** True when a setlist belongs in the active scope. */
function setlistInScope(setlist: Pick<Setlist, "artist_id">): boolean {
  if (isUnfiledScope()) {
    return !findArtistById(artists, normalizeArtistId(setlist.artist_id));
  }
  const scope = activeScopeArtist();
  if (!scope) return true;
  return normalizeArtistId(setlist.artist_id) === scope.id;
}

/** Blank draft pre-assigned to the active scope (unfiled in Unfiled scope). */
function blankDraftForScope(): Setlist {
  const draft = createDraft();
  draft.artist_id = activeScopeArtist()?.id ?? null;
  return draft;
}

/**
 * Keeps `current` inside the active scope after the cache changed underneath
 * it (filing, deletion, restore). A setlist that left the scope is replaced
 * by the first remaining in-scope one, otherwise a blank scope draft.
 */
function reselectCurrentInScope(): void {
  if (current && setlistInScope(current)) return;
  pendingLogoRemovals.clear();
  clearLogoPreview();
  const next = setlists.find((setlist) => setlistInScope(setlist));
  current = next ? cloneSetlist(next) : blankDraftForScope();
  dirty = !next;
}

/**
 * Header scope switcher: artist entries plus `Unfiled (N)` plus a landing
 * shortcut. Switching follows the existing setlist-switch guard (confirm
 * discard of a dirty editor) before the scope changes.
 */
async function switchScope(next: string): Promise<void> {
  if (enteringScope) return;
  if (blockDuringPropagation()) {
    renderScopePicker();
    return;
  }
  if (artistBusy) {
    setStatus("Wait for the current artist request to finish before switching scope.", "info");
    renderScopePicker();
    return;
  }
  if (next !== UNFILED_SCOPE && !artists.some((artist) => artist.id === next)) {
    renderScopePicker();
    return;
  }
  // A scope switch mid-snapshot/write could reselect the workspace out from
  // under a restore; refuse with a titled status instead.
  if (backingUp || restoring) {
    setStatus(
      `Scope switch blocked — ${backingUp ? "backup" : "restore"} in progress. Wait for it to finish.`,
      "error",
    );
    renderScopePicker();
    return;
  }
  if (pasteBusy) {
    setStatus("Scope switch blocked — paste in progress. Wait for it to finish.", "error");
    renderScopePicker();
    return;
  }
  if (captureGuard()) {
    renderScopePicker();
    return;
  }
  if (next === activeArtistId) {
    renderScopePicker();
    return;
  }
  if (dirty && !(await confirmDiscard())) {
    renderScopePicker();
    return;
  }

  pendingLogoRemovals.clear();
  clearLogoPreview();
  activeArtistId = next;
  hidePastePreview();
  landingVisible = false;
  const inScope = setlists.filter((setlist) => setlistInScope(setlist));
  current = inScope[0] ? cloneSetlist(inScope[0]) : blankDraftForScope();
  dirty = inScope.length === 0;
  renderAll();
  // A user scope switch expires every pending delete undo (issue #53).
  await clearSessionUndo();
  // Also for a dirty blank draft: the new scope's artist image must show.
  if (backendAvailable) {
    await loadLogoForCurrent();
  }
  fitPreview();

  const scope = activeScopeArtist();
  setStatus(`Switched to ${scope ? artistLabel(scope) : "Unfiled"} scope.`, "success");
  if (scope) void maybeOfferUnfiledAssignment(scope);
}

/**
 * Header scope picker. The value always mirrors `activeArtistId` (or the
 * landing shortcut); stale artist ids fall back to the landing instead of a
 * dead selection.
 */
function renderScopePicker(): void {
  const fragment = document.createDocumentFragment();
  for (const artist of artists) {
    fragment.append(artistOption(artist.id, artistLabel(artist)));
  }
  const unfiled = unfiledCount();
  fragment.append(artistOption(UNFILED_SCOPE, `Unfiled (${unfiled})`));
  fragment.append(artistOption(LANDING_PICKER_VALUE, "Choose artist…"));

  setlistArtistFilterSelect.replaceChildren(fragment);
  if (activeArtistId === null) {
    setlistArtistFilterSelect.value = LANDING_PICKER_VALUE;
  } else {
    setlistArtistFilterSelect.value = activeArtistId;
  }

  // New setlists belong to an artist; the Unfiled scope cannot create one.
  // The button stays activatable (`aria-disabled`, not `disabled`) so the
  // reason is announced on attempted activation, with an adjacent hint.
  const newUnavailable = isUnfiledScope();
  for (const button of [newSetlistButton, newSetlistTemplateButton]) {
    if (newUnavailable) {
      button.setAttribute("aria-disabled", "true");
    } else {
      button.removeAttribute("aria-disabled");
    }
  }
  newSetlistHint.hidden = !newUnavailable;
}

interface SetlistSelectEntry {
  id: string;
  title: string;
  date: string | null;
  monthKey: string | null;
}

/** `YYYY-MM` bucket for a valid calendar date; invalid/missing dates go to Undated. */
function setlistMonthKey(date: string | null): string | null {
  if (!date) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return `${match[1]}-${match[2]}`;
}

const setlistMonthFormatter = new Intl.DateTimeFormat(undefined, {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

function formatSetlistMonthLabel(key: string): string {
  const [year, month] = key.split("-").map(Number);
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, 1);
  if (Number.isNaN(parsed.getTime())) return key;
  return setlistMonthFormatter.format(parsed);
}

function currentSetlistMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function compareSetlistSelectEntries(
  left: SetlistSelectEntry,
  right: SetlistSelectEntry,
  upcoming: boolean,
): number {
  if (left.date && right.date && left.date !== right.date) {
    return left.date < right.date ? (upcoming ? -1 : 1) : upcoming ? 1 : -1;
  }
  if (left.date && !right.date) return -1;
  if (!left.date && right.date) return 1;
  const byTitle = left.title.localeCompare(right.title);
  if (byTitle !== 0) return byTitle;
  return left.id.localeCompare(right.id);
}

function renderSetlistSelect(): void {
  const fragment = document.createDocumentFragment();
  const options = setlists.filter((setlist) => setlistInScope(setlist));
  const hadScopedOptions = options.length > 0;

  const scope = activeScopeArtist();
  if (options.length === 0 && scope) {
    // The scope is real but empty: New assigns this artist, so say so.
    const empty = artistOption("", `No setlists by “${artistLabel(scope)}” yet — New uses this artist`);
    empty.disabled = true;
    fragment.append(empty);
  } else if (options.length === 0 && isUnfiledScope()) {
    const empty = artistOption("", "No unfiled setlists — switch to an artist scope to create");
    empty.disabled = true;
    fragment.append(empty);
  }

  // Never yank the open setlist out of the editor when it falls outside the
  // scope (a filed record after an artist delete); it stays selectable.
  if (current && !options.some((setlist) => setlist.id === current?.id)) {
    options.push(current);
  }

  const entries: SetlistSelectEntry[] = options.map((setlist) => {
    const isCurrent = current?.id === setlist.id;
    const source = isCurrent && current ? current : setlist;
    const rawDate = source.date?.trim() || null;
    const monthKey = setlistMonthKey(rawDate);
    const unsaved = isCurrent && !setlists.some((item) => item.id === setlist.id);
    const title = isCurrent ? current?.title : setlist.title;
    return {
      id: setlist.id,
      title: `${title?.trim() || "Untitled setlist"}${unsaved ? " (unsaved)" : ""}`,
      date: monthKey ? rawDate : null,
      monthKey,
    };
  });

  const monthGroups = new Map<string, SetlistSelectEntry[]>();
  const undated: SetlistSelectEntry[] = [];
  for (const entry of entries) {
    if (!entry.monthKey) {
      undated.push(entry);
      continue;
    }
    const group = monthGroups.get(entry.monthKey) ?? [];
    group.push(entry);
    monthGroups.set(entry.monthKey, group);
  }

  const currentMonth = currentSetlistMonthKey();
  const upcomingKeys = [...monthGroups.keys()].filter((key) => key >= currentMonth).sort();
  const pastKeys = [...monthGroups.keys()].filter((key) => key < currentMonth).sort().reverse();

  const appendGroup = (
    label: string,
    groupEntries: SetlistSelectEntry[],
    upcoming: boolean,
  ): void => {
    if (groupEntries.length === 0) return;
    groupEntries.sort((left, right) => compareSetlistSelectEntries(left, right, upcoming));
    const group = document.createElement("optgroup");
    group.label = label;
    for (const entry of groupEntries) {
      const option = document.createElement("option");
      option.value = entry.id;
      option.textContent = entry.title;
      group.append(option);
    }
    fragment.append(group);
  };

  // An empty scope shows its disabled placeholder plus the unsaved blank draft;
  // keep that draft a plain option instead of a contradictory "Undated" group.
  const onlyBlankDraft =
    !hadScopedOptions &&
    entries.length === 1 &&
    entries[0].monthKey === null &&
    entries[0].id === current?.id &&
    !setlists.some((setlist) => setlist.id === entries[0].id);
  if (onlyBlankDraft) {
    const option = document.createElement("option");
    option.value = entries[0].id;
    option.textContent = entries[0].title;
    fragment.append(option);
  } else {
    for (const key of upcomingKeys) {
      appendGroup(formatSetlistMonthLabel(key), monthGroups.get(key) ?? [], true);
    }
    appendGroup("Undated", undated, true);
    for (const key of pastKeys) {
      appendGroup(formatSetlistMonthLabel(key), monthGroups.get(key) ?? [], false);
    }
  }

  setlistSelect.replaceChildren(fragment);
  if (current) {
    setlistSelect.value = current.id;
  }
}

/**
 * Filing row for the current setlist. Visible only while the setlist has no
 * live artist: the retired per-setlist Artist select is gone, and an unfiled
 * editor save fails with the backend message until the record is filed here.
 */
function renderFileUnder(): void {
  if (!current) {
    setlistFileUnderRow.hidden = true;
    return;
  }

  const live = findArtistById(artists, normalizeArtistId(current.artist_id));
  setlistFileUnderRow.hidden = live !== null;
  if (live) return;

  const fragment = document.createDocumentFragment();
  const placeholder = artistOption("", "File under…");
  placeholder.disabled = true;
  fragment.append(placeholder);
  for (const artist of artists) {
    fragment.append(artistOption(artist.id, artistLabel(artist)));
  }
  setlistFileUnderSelect.replaceChildren(fragment);
  setlistFileUnderSelect.value = "";
  const title = current.title.trim() || "Untitled setlist";
  setlistFileUnderNote.textContent =
    `“${title}” has no artist — saving is blocked until it is filed. Choose an artist above.`;
}

/**
 * Files the current setlist under an artist through the normal save path and
 * moves on inside the active scope: a record filed away from the Unfiled
 * scope is replaced by the next unfiled setlist (or a blank draft).
 */
async function fileCurrentSetlist(artistId: string): Promise<void> {
  if (!current) return;
  if (blockDuringPropagation()) {
    renderFileUnder();
    return;
  }
  if (captureGuard()) {
    renderFileUnder();
    return;
  }
  const target = artists.find((artist) => artist.id === artistId);
  if (!target) {
    setStatus("That artist is no longer available. Pick another artist.", "error");
    renderFileUnder();
    return;
  }
  if (!ensureBackend()) {
    renderFileUnder();
    return;
  }

  current.artist_id = artistId;
  markDirty();
  const saved = await saveCurrent();
  if (!saved || !current) {
    renderItems();
    renderFileUnder();
    return;
  }

  const filedName = artistLabel(target);
  if (!setlistInScope(current)) {
    const filedTitle = current.title;
    reselectCurrentInScope();
    renderAll();
    if (backendAvailable) {
      await loadLogoForCurrent();
    }
    fitPreview();
    setStatus(`Filed “${filedTitle}” under ${filedName}.`, "success");
    return;
  }

  renderAll();
  setStatus(`Filed under ${filedName}.`, "success");
}

function artistLabel(artist: Artist): string {
  return artist.name.trim() || "Untitled artist";
}

function renderMeta(): void {
  if (!current) return;

  titleInput.value = current.title;
  venueInput.value = current.venue ?? "";
  dateInput.value = current.date ?? "";
  targetRuntimeInput.value = durationInputValue(
    normalizeTargetRuntimeSecs(current.target_runtime_secs),
  );
  markFieldInvalid(targetRuntimeInput, false);

  const persisted = setlists.some((setlist) => setlist.id === current?.id);
  deleteSetlistButton.textContent = persisted ? "Delete" : "Discard";
  dirtyIndicator.hidden = !dirty;
  dirtyIndicator.textContent = persisted ? "Unsaved changes" : "Not saved yet";
}

function renderLogoControls(): void {
  if (!current) return;

  // Feature 29: width and alignment always edit this setlist draft's own logo
  // config, whatever file the resolution chain shows (own → artist → none).
  // With no logo displayed the controls pre-size the next own logo; they stay
  // enabled whenever a draft is open except during the export capture.
  const width = clamp(current.logo.width_mm, LOGO_MIN_WIDTH_MM, LOGO_MAX_WIDTH_MM);
  logoWidthInput.value = String(width);
  logoWidthOutput.textContent = `${Math.round(width)} mm`;
  // Only the setlist's own logo can be removed here; an artist logo shown via
  // the resolution chain is not a setlist logo. A local upload preview counts
  // as the setlist's own logo for the Remove control.
  logoRemoveButton.disabled =
    exporting ||
    propagationBusy ||
    undoBusy ||
    setlistLogoBusy ||
    (!current.logo.file_name && !logoPreviewIsLocal);

  // Reset clears only this draft's own file so the live artist image resolves
  // again. It is available only when there is an own file to clear, the live
  // artist has a file (checked even when the setlist shows its own logo), and
  // the two differ. Already following, no own logo, and no artist logo are all
  // native-disabled states with no extra hint (the showing line covers them).
  const resetArtist = findArtistById(artists, normalizeArtistId(current.artist_id));
  const canResetToArtist = Boolean(
    current.logo.file_name &&
      resetArtist?.logo.file_name &&
      current.logo.file_name !== resetArtist.logo.file_name,
  );
  logoResetButton.disabled =
    exporting || propagationBusy || undoBusy || setlistLogoBusy || !canResetToArtist;
  const showResetHint = Boolean(
    current.logo.file_name && resetArtist && !resetArtist.logo.file_name,
  );
  logoResetHint.hidden = !showResetHint;
  if (showResetHint && resetArtist) {
    logoResetHint.textContent = `No artist logo — add one to “${artistLabel(resetArtist)}”, then use Reset to show it here.`;
    logoResetButton.setAttribute("aria-describedby", "logo-reset-hint");
  } else {
    logoResetHint.textContent = "";
    logoResetButton.removeAttribute("aria-describedby");
  }

  for (const radio of alignmentRadios) {
    radio.checked = radio.value === current.logo.alignment;
  }

  renderLogoShowing();
}

/** Which logo the sheet currently displays (Feature 16 resolution). */
function effectiveLogoCase(): "own" | "artist" | "none" {
  if (!current) return "none";
  if (current.logo.file_name) return "own";
  const artist = findArtistById(artists, normalizeArtistId(current.artist_id));
  if (artist?.logo.file_name) return "artist";
  return "none";
}

/** The live artist record behind a setlist with no own logo, if any. */
function effectiveLogoArtist(): Artist | null {
  if (!current || current.logo.file_name) return null;
  return findArtistById(artists, normalizeArtistId(current.artist_id));
}

/**
 * Visible showing line naming the image source and the per-setlist size target
 * (Feature 29). Stays `role="note"`, never live.
 */
function renderLogoShowing(): void {
  if (!current) {
    logoShowingEl.textContent = "No logo yet";
    return;
  }
  const logoCase = effectiveLogoCase();
  if (logoCase === "own") {
    logoShowingEl.textContent = "Setlist logo — size applies to this setlist only.";
    return;
  }
  // A fresh upload shows before its stored file name exists (import in flight
  // or backend unavailable); the fieldset already displays it, so never claim
  // "No logo yet" for it.
  if (logoPreviewIsLocal) {
    logoShowingEl.textContent = "Setlist logo — size applies to this setlist only.";
    return;
  }
  const artist = effectiveLogoArtist();
  if (logoCase === "artist" && artist) {
    logoShowingEl.textContent = `“${artistLabel(artist)}” logo (from the artist) — size applies to this setlist only.`;
    return;
  }
  if (artist) {
    logoShowingEl.textContent = `No logo yet — add an image above, or add one to “${artistLabel(artist)}” and it will appear here.`;
    return;
  }
  logoShowingEl.textContent = "No logo yet — add an image above.";
}

function renderSheetOptions(): void {
  if (!current) return;

  const options = withSheetDefaults(current.sheet_options);
  for (const [key, input] of sheetOptionInputs) {
    input.checked = options[key];
  }
}

function renderPageModeControls(): void {
  if (!current) return;

  const mode = withPageModeDefaults(current.page_mode);
  for (const radio of pageModeRadios) {
    radio.checked = radio.value === mode;
  }
}

function renderLibrary(): void {
  const query = songSearch.value.trim().toLocaleLowerCase();
  const scoped = songs.filter((song) => songInScope(song));
  const matching = scoped
    .filter((song) => {
      if (!query) return true;
      return [
        song.title,
        resolveArtistName(song, artists),
        song.key,
        song.tuning,
        formatCapo(song.capo),
      ]
        .filter((value): value is string => Boolean(value))
        .some((value) => value.toLocaleLowerCase().includes(query));
    })
    .filter((song) => !tuningOnly || Boolean(song.tuning?.trim()));
  const ordered = [...matching].sort((left, right) =>
    compareLibrarySongs(left, right, songSort),
  );

  reconcileLibraryEditor(ordered);

  // The badge counts the active scope, not the whole library: totals live on
  // the landing page.
  songCountEl.textContent = String(scoped.length);
  songCountEl.setAttribute(
    "aria-label",
    `${scoped.length} ${scoped.length === 1 ? "song" : "songs"} in this scope`,
  );

  // Library-only cache changes (duplicate/delete/paste) reach here without a
  // form resync; keep the Add-form duplicate hint in step with the cache.
  syncNewSongDuplicateHint();

  if (ordered.length === 0) {
    songListEl.replaceChildren(el("li", "empty-state", libraryEmptyMessage(query)));
    return;
  }

  const histories = buildSongSetlistHistories();
  const fragment = document.createDocumentFragment();
  for (const song of ordered) {
    fragment.append(buildLibraryRow(song, histories.get(song.id)));
  }
  songListEl.replaceChildren(fragment);
}

function libraryEmptyMessage(query: string): string {
  const scope = activeScopeArtist();
  if (isUnfiledScope()) {
    if (unfiledSongs().length === 0)
      return "No unfiled songs yet. Unfiled means no artist yet — file these or pick an artist scope above.";
    if (query) {
      return tuningOnly
        ? "No unfiled songs with tuning match that search."
        : "No unfiled songs match that search.";
    }
    if (tuningOnly) return "No unfiled songs have a tuning set.";
    return "No unfiled songs match that search.";
  }

  const scopedCount = songs.filter((song) => songInScope(song)).length;
  if (scope) {
    const name = artistLabel(scope);
    if (scopedCount === 0) return `No songs by “${name}” yet.`;
    if (query) {
      return tuningOnly
        ? `No songs by “${name}” with tuning match that search.`
        : `No songs by “${name}” match that search.`;
    }
    if (tuningOnly) return `No songs by “${name}” have a tuning set.`;
    return `No songs by “${name}” match that search.`;
  }

  if (songs.length === 0) return "No songs yet. Add the first one below.";
  if (query) {
    return tuningOnly
      ? "No songs with tuning match that search."
      : "No songs match that search.";
  }
  if (tuningOnly) return "No songs have a tuning set.";
  return "No songs match that search.";
}

function sortSongsByTitle(): void {
  songs.sort((left, right) => left.title.localeCompare(right.title));
}

/** Sorts by the chosen field, puts missing values last, and falls back to title. */
function compareLibrarySongs(left: Song, right: Song, sort: SongSortKey): number {
  const valueFor = (song: Song): string => {
    if (sort === "artist") return resolveArtistName(song, artists);
    return (song[sort] ?? "").trim();
  };
  const leftValue = valueFor(left);
  const rightValue = valueFor(right);

  if (!leftValue && rightValue) return 1;
  if (leftValue && !rightValue) return -1;

  const primary = leftValue.localeCompare(rightValue);
  if (primary !== 0) return primary;
  return sort === "title" ? 0 : left.title.localeCompare(right.title);
}

interface SongSetlistHistory {
  count: number;
  latestDate: string | null;
  /** Cached setlists containing the song (one entry per setlist). */
  setlists: Setlist[];
}

/**
 * Per-song setlist history derived from the saved setlists cache only (never
 * the open draft): how many cached setlists contain the song id, the latest
 * date among them, and the setlists themselves for the issue #29 reverse
 * lookup. Matching is by `Song.id` only, deduped per setlist; undated
 * setlists count but contribute no date.
 */
function buildSongSetlistHistories(): Map<string, SongSetlistHistory> {
  const histories = new Map<string, SongSetlistHistory>();
  for (const setlist of setlists) {
    const songIds = new Set<string>();
    for (const item of setlist.items) {
      if ("Song" in item) songIds.add(item.Song.id);
    }
    const date = setlist.date?.trim() || null;
    for (const songId of songIds) {
      const history = histories.get(songId) ?? {
        count: 0,
        latestDate: null,
        setlists: [],
      };
      history.count += 1;
      if (date && (!history.latestDate || date > history.latestDate)) {
        history.latestDate = date;
      }
      history.setlists.push(setlist);
      histories.set(songId, history);
    }
  }
  return histories;
}

/** Truthful history label: setlists may be future plans, so never "played". */
function formatSongSetlistHistory(
  history: SongSetlistHistory | undefined,
): string | null {
  if (!history || history.count === 0) return null;
  const count = `in ${history.count} ${history.count === 1 ? "setlist" : "setlists"}`;
  const date = history.latestDate ? formatGigDate(history.latestDate) : null;
  return date ? `${count} · last setlist ${date}` : count;
}

/**
 * Reverse-lookup order (issue #29): most-recent date first (`YYYY-MM-DD`
 * strings compare chronologically), undated setlists last, then title
 * A–Z, then id — so equal date+title pairs still have a stable order.
 */
function sortSetlistsContainingSong(containing: readonly Setlist[]): Setlist[] {
  return [...containing].sort((left, right) => {
    const leftDate = left.date?.trim() || null;
    const rightDate = right.date?.trim() || null;
    if (leftDate && !rightDate) return -1;
    if (!leftDate && rightDate) return 1;
    if (leftDate && rightDate && leftDate !== rightDate) {
      return leftDate < rightDate ? 1 : -1;
    }
    const byTitle = displaySetlistTitle(left).localeCompare(displaySetlistTitle(right));
    if (byTitle !== 0) return byTitle;
    return left.id.localeCompare(right.id);
  });
}

/**
 * Entry sub-line: the formatted date when present, the resolved artist (or
 * "Unfiled") only when the setlist differs from the active scope, and
 * "Current" for the open setlist.
 */
function formatSongSetlistEntryMeta(setlist: Setlist): string | null {
  const artist = findArtistById(artists, normalizeArtistId(setlist.artist_id));
  const artistPart = artist
    ? artist.id !== activeArtistId
      ? artistLabel(artist)
      : null
    : isUnfiledScope()
      ? null
      : "Unfiled";
  const parts = [
    formatGigDate(setlist.date?.trim() || null),
    artistPart,
    current?.id === setlist.id ? "Current" : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : null;
}

interface ListDialogOption {
  value: string;
  title: string;
  meta?: string | null;
  current?: boolean;
}

interface ListDialogOptions {
  heading: string;
  description?: string;
  options: readonly ListDialogOption[];
  cancelLabel: string;
  /** Restores focus to the originating/stable control once the modal is gone. */
  restoreFocus: () => void;
}

/**
 * Shared list dialog behind reverse lookup (#29) and New templates (#32): the
 * same inert/focus machinery as `showChoiceDialog` (background inert outside
 * `.app-shell`, focus trapped inside, Escape/cancel resolve null, focus
 * restored on settle) and counts as unsaved work through `choiceDialogOpen`
 * while open. Entry buttons are created before the settle closure exists, so
 * clicks go through the `settleDialog` holder assigned inside the promise
 * executor.
 */
function showListDialog(options: ListDialogOptions): Promise<string | null> {
  if (choiceDialogOpen) return Promise.resolve(null);
  choiceDialogOpen = true;

  let settleDialog: ((value: string | null) => void) | null = null;

  const titleId = "list-dialog-title";
  const descriptionId = "list-dialog-description";
  const overlay = el("div", "choice-overlay");
  const dialog = el("div", "choice-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", titleId);

  const heading = el("h2", undefined, options.heading);
  heading.id = titleId;

  let body: HTMLParagraphElement | null = null;
  if (options.description) {
    body = el("p", "choice-dialog-body", options.description);
    body.id = descriptionId;
    dialog.setAttribute("aria-describedby", descriptionId);
  }

  const list = el("ul", "dialog-choice-list");
  for (const option of options.options) {
    const button = el("button", "dialog-choice-entry");
    button.type = "button";
    if (option.current) {
      button.setAttribute("aria-current", "true");
    }
    button.setAttribute(
      "aria-label",
      option.meta ? `${option.title} — ${option.meta}` : option.title,
    );
    button.append(el("span", "dialog-choice-title", option.title));
    if (option.meta) {
      button.append(el("span", "dialog-choice-meta", option.meta));
    }
    button.addEventListener("click", () => settleDialog?.(option.value));
    const item = el("li");
    item.append(button);
    list.append(item);
  }

  const actions = el("div", "choice-dialog-actions");
  const cancelButton = el("button", "btn", options.cancelLabel);
  cancelButton.type = "button";
  cancelButton.addEventListener("click", () => settleDialog?.(null));
  actions.append(cancelButton);

  if (body) {
    dialog.append(heading, body, list, actions);
  } else {
    dialog.append(heading, list, actions);
  }
  overlay.append(dialog);

  for (const node of document.querySelectorAll(".app-shell > header, .app-shell > main")) {
    node.setAttribute("inert", "");
  }
  if (landingVisible) landingOverlay.setAttribute("inert", "");
  document.body.append(overlay);

  return new Promise<string | null>((resolve) => {
    let settled = false;
    let chosen: string | null = null;

    const focusableButtons = (): HTMLButtonElement[] =>
      Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).filter(
        (button) => !button.disabled,
      );

    const finish = (): void => {
      choiceDialogOpen = false;
      document.removeEventListener("keydown", handleKeydown);
      document.removeEventListener("focusin", handleFocusIn);
      overlay.remove();
      landingOverlay.removeAttribute("inert");
      // Restores the normal header/main state; when the landing overlay is
      // still visible it keeps them inert.
      syncLandingInert();
      try {
        options.restoreFocus();
      } finally {
        resolve(chosen);
      }
    };

    const settle = (value: string | null): void => {
      if (settled) return;
      settled = true;
      chosen = value;
      overlay.classList.add("is-closing");

      const reducedMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.setTimeout(finish, reducedMotion ? 0 : 110);
    };
    settleDialog = settle;

    const handleKeydown = (event: KeyboardEvent): void => {
      if (settled) return;
      if (event.key === "Escape") {
        event.preventDefault();
        settle(null);
        return;
      }
      if (event.key !== "Tab") return;
      const buttons = focusableButtons();
      if (buttons.length === 0) return;
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    const handleFocusIn = (event: FocusEvent): void => {
      if (settled) return;
      if (event.target instanceof Node && overlay.contains(event.target)) return;
      focusableButtons()[0]?.focus();
    };

    // No backdrop close: a backdrop press only keeps focus inside the dialog.
    overlay.addEventListener("pointerdown", (event) => {
      if (event.target !== overlay) return;
      event.preventDefault();
      focusableButtons()[0]?.focus();
    });
    document.addEventListener("keydown", handleKeydown);
    document.addEventListener("focusin", handleFocusIn);

    focusableButtons()[0]?.focus();
  });
}

function showSongSetlistsDialog(
  song: Song,
  entries: Setlist[],
  restoreFocus: () => void,
): Promise<string | null> {
  return showListDialog({
    heading: `Setlists containing “${song.title}”`,
    options: entries.map((setlist) => ({
      value: setlist.id,
      title: displaySetlistTitle(setlist),
      meta: formatSongSetlistEntryMeta(setlist),
      current: current?.id === setlist.id,
    })),
    cancelLabel: "Close",
    restoreFocus,
  });
}

/**
 * Issue #29 opener behind the library history button. Re-derives the history
 * at activation so a stale row (cache changed without a re-render) syncs via
 * `renderLibrary` instead of opening an empty dialog. The chosen setlist
 * loads through the shared picker loader; a refused load (dirty discard
 * declined, guards, missing cache entry, or the already-open setlist)
 * leaves the draft untouched and returns focus to the history button, while
 * a successful load moves focus to the header picker like a picker choice.
 */
async function openSongSetlistsDialog(
  song: Song,
  historyButton: HTMLButtonElement,
): Promise<void> {
  if (landingVisible || choiceDialogOpen) return;
  if (blockLibraryActionWhileBusy() || captureGuard()) return;

  const restoreHistoryFocus = (): void => {
    if (historyButton.isConnected) {
      historyButton.focus();
    } else {
      setlistSelect.focus();
    }
  };

  const history = buildSongSetlistHistories().get(song.id);
  const entries = history ? sortSetlistsContainingSong(history.setlists) : [];
  if (!history || entries.length === 0) {
    renderLibrary();
    setStatus(`“${displaySongTitle(song)}” is not in any saved setlist.`, "info");
    restoreHistoryFocus();
    return;
  }

  const chosenId = await showSongSetlistsDialog(song, entries, restoreHistoryFocus);
  if (!chosenId) return;

  const loaded = await loadSetlistById(chosenId);
  if (loaded) {
    setlistSelect.focus();
  } else {
    restoreHistoryFocus();
  }
}

function buildLibraryRow(song: Song, history: SongSetlistHistory | undefined): HTMLLIElement {
  const row = el("li", "song-item");
  const editor = libraryEditor;
  const editing = editor !== null && editor.songId === song.id;
  if (editing) row.classList.add("is-editing");

  const info = el("div", "song-info");
  info.append(el("span", "song-item-title", song.title));

  // The scope names the artist, so the metadata only names a row that
  // resolves to a different (legacy or guest) artist.
  const scopeName = activeScopeArtist()?.name.trim().toLocaleLowerCase();
  const artistName = resolveArtistName(song, artists);
  const metaParts = [
    artistName && artistName.toLocaleLowerCase() !== scopeName ? artistName : null,
    song.key?.trim(),
    song.tuning?.trim(),
    formatCapo(song.capo),
    song.bpm ? `${song.bpm} BPM` : null,
    song.duration_secs != null ? formatDuration(song.duration_secs) : null,
  ].filter((part): part is string => Boolean(part));
  if (metaParts.length > 0) {
    info.append(el("span", "song-item-meta", metaParts.join(" · ")));
  }
  // History gets its own line: the pane is narrow enough that appending it
  // to the meta line would ellipsis-truncate the date away. With a history
  // it is a button opening the issue #29 reverse lookup; without one there
  // is nothing clickable.
  const historyText = formatSongSetlistHistory(history);
  let historyButton: HTMLButtonElement | null = null;
  if (history && historyText) {
    const button = el("button", "song-history-button", historyText);
    button.type = "button";
    button.setAttribute("aria-haspopup", "dialog");
    button.title = historyText;
    button.setAttribute(
      "aria-label",
      `${historyText} — show setlists containing ${song.title}`,
    );
    button.addEventListener("click", () => {
      void openSongSetlistsDialog(song, button);
    });
    info.append(button);
    historyButton = button;
  } else {
    info.append(el("span", "song-item-meta", "Not in any setlist"));
  }

  const actions = el("div", "song-item-actions");
  const addButton = el("button", "btn btn-small btn-quiet", "Add");
  addButton.type = "button";
  addButton.setAttribute("aria-label", `Add ${song.title} to the setlist`);
  addButton.addEventListener("click", () => addSongToSetlist(song));

  const copyButton = el("button", "icon-button");
  copyButton.type = "button";
  copyButton.title = `Duplicate ${song.title}`;
  copyButton.setAttribute("aria-label", `Duplicate ${song.title} in the library`);
  copyButton.append(copyIcon());
  copyButton.addEventListener("click", () => {
    void duplicateLibrarySong(song);
  });

  const editButton = el("button", "icon-button");
  editButton.type = "button";
  editButton.dataset.editSongId = song.id;
  editButton.title = `Edit ${song.title}`;
  editButton.setAttribute("aria-label", `Edit ${song.title} in the library`);
  editButton.setAttribute("aria-expanded", String(editing));
  if (editing) editButton.setAttribute("aria-controls", libraryEditorId(song.id));
  editButton.append(editIcon());
  editButton.addEventListener("click", () => openLibraryEditor(song.id));

  const removeButton = el("button", "icon-button", "✕");
  removeButton.type = "button";
  removeButton.title = `Remove ${song.title} from the library`;
  removeButton.setAttribute("aria-label", `Remove ${song.title} from the library`);
  removeButton.addEventListener("click", () => {
    void deleteLibrarySong(song);
  });

  if (restoring || backingUp || artistDeleting || pasteBusy) {
    addButton.disabled = true;
    copyButton.disabled = true;
    editButton.disabled = true;
    removeButton.disabled = true;
    if (historyButton) historyButton.disabled = true;
  }

  actions.append(addButton, copyButton, editButton, removeButton);
  row.append(info, actions);
  if (editing && editor) row.append(buildLibraryEditor(song, editor));
  return row;
}

/** Copy glyph (two overlapping sheets) built as SVG so no font fallback is needed. */
function copyIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "17");
  svg.setAttribute("height", "17");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  for (const [x, y] of [
    ["9", "9"],
    ["4", "4"],
  ] as const) {
    const sheet = document.createElementNS(ns, "rect");
    sheet.setAttribute("x", x);
    sheet.setAttribute("y", y);
    sheet.setAttribute("width", "11");
    sheet.setAttribute("height", "11");
    sheet.setAttribute("rx", "2");
    svg.append(sheet);
  }

  return svg;
}

/** Pencil glyph for the inline library editor. */
function editIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "17");
  svg.setAttribute("height", "17");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  const outline = document.createElementNS(ns, "path");
  outline.setAttribute("d", "M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3Z");
  const nib = document.createElementNS(ns, "path");
  nib.setAttribute("d", "M13.5 6.5l4 4");
  svg.append(outline, nib);

  return svg;
}

function renderItems(): void {
  if (!current) {
    itemList.replaceChildren();
    emptyItems.hidden = true;
    return;
  }

  const fragment = document.createDocumentFragment();
  let songNumber = 0;

  current.items.forEach((item, index) => {
    if ("Song" in item) {
      songNumber += 1;
      fragment.append(buildSongItem(item.Song, index, songNumber));
    } else {
      fragment.append(buildBreakItem(item.Break, index));
    }
  });

  itemList.replaceChildren(fragment);
  if (current.items.length === 0 && isUnfiledScope()) {
    emptyItems.textContent =
      "Add songs from the library or insert a break to start the running order. New setlists are created from an artist scope.";
  } else {
    emptyItems.textContent =
      "Add songs from the library or insert a break to start the running order.";
  }
  emptyItems.hidden = current.items.length > 0;
  renderSummary();
}

function buildSongItem(song: Song, index: number, songNumber: number): HTMLLIElement {
  const row = el("li", "item-row");
  row.draggable = true;
  row.dataset.index = String(index);

  const number = buildItemLead(String(songNumber));
  const main = el("div", "item-main");
  const heading = el("div", "item-heading");
  const titleNode = el("span", "item-title", song.title || "Untitled song");
  const metaNode = el("span", "item-sub");
  heading.append(titleNode, metaNode);
  main.append(heading);

  // The setlist header names its artist, so the row repeats it only when the
  // item resolves to a different (legacy or guest) artist. Resolve live: filing
  // the setlist can change `current` after the row is built.
  const refreshMeta = (): void => {
    const itemArtist = resolveArtistName(song, artists).trim();
    const setlistArtist = findArtistById(artists, normalizeArtistId(current?.artist_id));
    const repeatsSetlist =
      itemArtist !== "" &&
      itemArtist.toLocaleLowerCase() === setlistArtist?.name.trim().toLocaleLowerCase();
    const parts = [
      repeatsSetlist ? null : itemArtist || null,
      song.key?.trim(),
      song.tuning?.trim(),
      formatCapo(song.capo),
      song.bpm ? `${song.bpm} BPM` : null,
      song.duration_secs != null ? formatDuration(song.duration_secs) : null,
    ].filter((part): part is string => Boolean(part));
    metaNode.textContent = parts.join(" · ");
    metaNode.hidden = parts.length === 0;
  };
  refreshMeta();

  const details = el("details", "item-details");
  details.append(el("summary", "item-details-summary", "Edit details"));

  const fields = el("div", "item-fields");
  const titleField = textField("Title", song.title, "Song title");
  titleField.input.addEventListener("input", () => {
    if (captureGuard()) return;
    song.title = titleField.input.value;
    titleNode.textContent = song.title.trim() || "Untitled song";
    markDirty();
    renderSheet();
  });

  const artistField = textField("Artist", song.artist ?? "", "Artist");
  artistField.element.append(
    el(
      "span",
      "item-field-hint",
      "Not printed on the sheet — put on-paper notes in Comment.",
    ),
  );
  artistField.input.addEventListener("input", () => {
    if (captureGuard()) return;
    song.artist = trimmedOrNull(artistField.input.value);
    refreshMeta();
    markDirty();
    renderSheet();
  });

  const keyField = textField("Key", song.key ?? "", "Em");
  keyField.element.classList.add("item-wide");
  keyField.input.addEventListener("input", () => {
    if (captureGuard()) return;
    song.key = trimmedOrNull(keyField.input.value);
    refreshMeta();
    markDirty();
    renderSheet();
  });

  const tuningField = textField("Tuning", song.tuning ?? "", "E Std");
  tuningField.input.maxLength = 24;
  tuningField.input.addEventListener("input", () => {
    if (captureGuard()) return;
    song.tuning = trimmedOrNull(tuningField.input.value);
    refreshMeta();
    markDirty();
    renderSheet();
  });

  const capoField = textField("Capo", song.capo ?? "", "2");
  capoField.input.maxLength = 24;
  capoField.input.autocomplete = "off";
  capoField.input.addEventListener("input", () => {
    if (captureGuard()) return;
    song.capo = trimmedOrNull(capoField.input.value);
    refreshMeta();
    markDirty();
    renderSheet();
  });

  const bpmField = numberField("BPM", song.bpm, 1, 400);
  bpmField.input.addEventListener("change", () => {
    if (captureGuard()) return;
    const value = bpmField.input.valueAsNumber;
    song.bpm = Number.isFinite(value) ? clamp(Math.round(value), 1, 400) : null;
    bpmField.input.value = song.bpm === null ? "" : String(song.bpm);
    refreshMeta();
    markDirty();
    renderSheet();
  });

  const durationField = textField(
    "Duration",
    durationInputValue(song.duration_secs),
    "4:30",
  );
  durationField.input.addEventListener("change", () => {
    if (captureGuard()) return;
    const raw = durationField.input.value.trim();
    const parsed = parseDuration(raw);
    if (raw && parsed === null) {
      markFieldInvalid(durationField.input, true);
      setStatus("Use mm:ss (for example 4:30) for song durations.", "error");
      return;
    }
    markFieldInvalid(durationField.input, false);
    song.duration_secs = parsed;
    refreshMeta();
    markDirty();
    renderSheet();
  });

  const notesField = textField("Comment", song.notes ?? "", "Count-in, cue…");
  notesField.element.classList.add("item-wide");
  notesField.input.maxLength = MAX_COMMENT_CHARS;
  notesField.input.addEventListener("input", () => {
    if (captureGuard()) return;
    song.notes = trimmedOrNull(notesField.input.value);
    markDirty();
    renderSheet();
  });

  fields.append(
    titleField.element,
    artistField.element,
    keyField.element,
    tuningField.element,
    capoField.element,
    bpmField.element,
    durationField.element,
    notesField.element,
  );
  details.append(fields);
  main.append(details);

  row.append(number, main, buildItemActions(index));
  return row;
}

function buildBreakItem(breakItem: BreakItem, index: number): HTMLLIElement {
  const row = el("li", "item-row break-item");
  row.draggable = true;
  row.dataset.index = String(index);

  const number = buildItemLead("—");
  const main = el("div", "item-main");
  const heading = el("div", "item-heading");
  const titleNode = el("span", "item-title", breakHeading(breakItem.label));
  const metaNode = el("span", "item-sub");
  heading.append(titleNode, metaNode);
  main.append(heading);

  const refreshTitle = (): void => {
    titleNode.textContent = breakHeading(breakItem.label);
  };

  const refreshMeta = (): void => {
    updateBreakMeta(metaNode, breakItem);
  };
  refreshMeta();

  const details = el("details", "item-details");
  details.append(el("summary", "item-details-summary", "Edit break"));

  const fields = el("div", "item-fields");

  const labelField = textField("Label", breakItem.label ?? "", "Intermission / Encore");
  labelField.input.maxLength = MAX_BREAK_LABEL_CHARS;
  labelField.input.addEventListener("input", () => {
    if (captureGuard()) return;
    breakItem.label = trimmedOrNull(labelField.input.value);
    refreshTitle();
    markDirty();
    renderSheet();
  });

  const durationField = textField(
    "Duration",
    durationInputValue(breakItem.duration_secs),
    "10:00",
  );
  durationField.input.dataset.field = "break-duration";
  // Fits the longest valid value, `600:00` (36000 seconds).
  durationField.input.maxLength = 6;
  durationField.input.addEventListener("change", () => {
    if (captureGuard()) return;
    const committed = commitBreakDurationInput(durationField.input, breakItem);
    if (!committed.ok) {
      setStatus(committed.error, "error");
      return;
    }

    markDirty();
    renderSheet();
  });

  const noteField = textField("Comment", breakItem.note ?? "", "Tune down, speech…");
  noteField.input.maxLength = MAX_COMMENT_CHARS;
  noteField.input.addEventListener("input", () => {
    if (captureGuard()) return;
    breakItem.note = trimmedOrNull(noteField.input.value);
    refreshMeta();
    markDirty();
    renderSheet();
  });

  fields.append(labelField.element, durationField.element, noteField.element);
  details.append(fields);
  main.append(details);

  row.append(number, main, buildItemActions(index));
  return row;
}

/** Custom break heading, falling back to the generic `Break`. */
function breakHeading(label: string | null | undefined): string {
  return label?.trim() || "Break";
}

/**
 * Break fields share song-duration parsing, but stay `mm:ss`: no hour part and
 * no seconds value of 60 or more (`99:99` is a typo, not 100 minutes 39 s).
 */
function parseBreakDuration(value: string): number | null {
  const trimmed = value.trim();
  const parsed = parseDuration(trimmed);
  if (parsed === null) return null;

  const parts = trimmed.split(":");
  if (parts.length > 2 || parts.some((part) => !/^\d+$/.test(part))) {
    return null;
  }
  if (parts.length === 2 && Number(parts[1]) >= 60) {
    return null;
  }

  return parsed;
}

/** Refreshes the break row subtitle from the model item. */
function updateBreakMeta(metaNode: HTMLElement, breakItem: BreakItem): void {
  metaNode.textContent = [
    formatBreakDuration(breakItem.duration_secs),
    breakItem.note?.trim(),
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

type BreakDurationCommit =
  | { ok: true; changed: boolean }
  | { ok: false; error: string };

/**
 * Validates the rendered break field and commits its seconds to the model.
 *
 * Used by both the field's `change` handler and the pre-save pass, so a
 * Ctrl/Cmd+S with the field still focused cannot save a stale duration. Invalid
 * input marks the field and leaves the model untouched; valid input also
 * normalizes the field text and refreshes the row subtitle.
 */
function commitBreakDurationInput(
  input: HTMLInputElement,
  breakItem: BreakItem,
): BreakDurationCommit {
  const parsed = parseBreakDuration(input.value.trim());
  if (parsed === null) {
    markFieldInvalid(input, true);
    return {
      ok: false,
      error:
        "Break duration must use mm:ss between 0:00 and 600:00; blank is not allowed.",
    };
  }
  if (parsed > MAX_BREAK_SECS) {
    markFieldInvalid(input, true);
    return {
      ok: false,
      error: "Break duration must be at most 600:00 (10 hours).",
    };
  }

  markFieldInvalid(input, false);
  const changed = breakItem.duration_secs !== parsed;
  breakItem.duration_secs = parsed;
  input.value = durationInputValue(parsed);

  const metaNode = input
    .closest<HTMLElement>(".item-row")
    ?.querySelector<HTMLElement>(".item-sub");
  if (metaNode) updateBreakMeta(metaNode, breakItem);

  return { ok: true, changed };
}

type TargetRuntimeCommit =
  | { ok: true; changed: boolean }
  | { ok: false; error: string };

/**
 * Validates the meta target field and commits its seconds to the model.
 *
 * Mirrors the break-duration commit: empty clears to no target, valid `mm:ss`
 * text normalizes in place, and invalid or oversized input marks the field
 * and leaves the model untouched. Used by the field's `change` handler and
 * the pre-save pass, so Ctrl/Cmd+S cannot save a stale target.
 */
function commitTargetRuntimeInput(): TargetRuntimeCommit {
  if (!current) {
    return { ok: false, error: "No setlist is open to take a target runtime." };
  }

  const raw = targetRuntimeInput.value.trim();
  if (!raw) {
    markFieldInvalid(targetRuntimeInput, false);
    const changed = normalizeTargetRuntimeSecs(current.target_runtime_secs) !== null;
    current.target_runtime_secs = null;
    return { ok: true, changed };
  }

  const parsed = parseBreakDuration(raw);
  if (parsed === null) {
    markFieldInvalid(targetRuntimeInput, true);
    return {
      ok: false,
      error:
        "Target runtime must use mm:ss (for example 60:00); leave it empty for no target.",
    };
  }
  if (parsed === 0) {
    markFieldInvalid(targetRuntimeInput, true);
    return {
      ok: false,
      error: "Target runtime must be at least 0:01; leave it empty for no target.",
    };
  }
  if (parsed > MAX_TARGET_RUNTIME_SECS) {
    markFieldInvalid(targetRuntimeInput, true);
    return { ok: false, error: "Target runtime must be at most 600:00 (10 hours)." };
  }

  markFieldInvalid(targetRuntimeInput, false);
  const changed = current.target_runtime_secs !== parsed;
  current.target_runtime_secs = parsed;
  targetRuntimeInput.value = durationInputValue(parsed);

  return { ok: true, changed };
}

function buildItemLead(label: string): HTMLSpanElement {
  const lead = el("span", "item-lead");
  lead.append(el("span", "item-number tabular", label));
  const grip = el("span", "drag-grip", "⠿");
  grip.setAttribute("aria-hidden", "true");
  grip.title = "Drag to reorder";
  lead.append(grip);
  return lead;
}

function buildItemActions(index: number): HTMLDivElement {
  const actions = el("div", "item-actions");
  const lastIndex = (current?.items.length ?? 1) - 1;

  const up = actionButton("↑", "Move item up", "up", index);
  up.disabled = index === 0;
  const down = actionButton("↓", "Move item down", "down", index);
  down.disabled = index >= lastIndex;
  const remove = actionButton("✕", "Remove item", "remove", index);

  actions.append(up, down, remove);
  return actions;
}

function actionButton(
  label: string,
  accessibleName: string,
  action: string,
  index: number,
): HTMLButtonElement {
  const button = el("button", "icon-button", label);
  button.type = "button";
  button.dataset.action = action;
  button.dataset.index = String(index);
  button.title = accessibleName;
  button.setAttribute("aria-label", accessibleName);
  return button;
}

/** Total-vs-target wording for the summary; `null` when no target is set. */
function targetSummaryPart(
  totalSecs: number,
  targetSecs: number | null | undefined,
): string | null {
  const target = normalizeTargetRuntimeSecs(targetSecs);
  if (target === null) return null;

  const targetLabel = `target ${durationInputValue(target)}`;
  if (totalSecs === target) return `on target · ${targetLabel}`;

  const difference = formatBreakDuration(Math.abs(totalSecs - target));
  return `${difference} ${totalSecs > target ? "over" : "under"} target · ${targetLabel}`;
}

function renderSummary(): void {
  if (!current) {
    setlistSummary.textContent = "";
    return;
  }

  const totalSecs = setlistDurationSecs(current);
  const songCount = current.items.filter((item) => "Song" in item).length;
  const breakCount = current.items.filter((item) => "Break" in item).length;
  // The `· artist` suffix is gone (redundant inside a scope); the non-matching
  // count stays for legacy leftovers, resolved against the active scope.
  const scope = activeScopeArtist();
  const mismatches = scope
    ? current.items.filter(
        (item) =>
          "Song" in item &&
          resolveArtistForSong(item.Song, artists)?.id !== scope.id,
      ).length
    : 0;

  const targetPart = targetSummaryPart(totalSecs, current.target_runtime_secs);

  if (current.items.length === 0) {
    setlistSummary.textContent = targetPart
      ? `Empty running order · ${targetPart}`
      : "Empty running order";
    return;
  }

  const parts = [
    `${songCount} ${songCount === 1 ? "song" : "songs"}`,
    breakCount > 0 ? `${breakCount} ${breakCount === 1 ? "break" : "breaks"}` : null,
    `${formatRuntime(totalSecs)} total`,
    targetPart,
    mismatches > 0 && scope
      ? `${mismatches} ${mismatches === 1 ? "song" : "songs"} not by ${artistLabel(scope)}`
      : null,
  ].filter((part): part is string => Boolean(part));

  setlistSummary.textContent = parts.join(" · ");
}

function renderSheet(): void {
  // Export temporarily mutates the live sheet and holds the raster; ignoring
  // edits here keeps the capture consistent. The export finally block renders
  // the latest state once the sheet is restored.
  if (exporting) return;

  if (!current) {
    sheet.replaceChildren();
    sheetPages.replaceChildren();
    sheetFrame.classList.remove("is-framed");
    renderedPageCount = 0;
    return;
  }

  // The class (not inline styles) is the single switch for the multiple-page
  // escape hatch in both the screen and print stylesheets. It must be applied
  // before the height measurements below.
  const multi = isMultiPage();
  sheet.classList.toggle("multipage", multi);
  // In multiple mode the tall sheet stays in the DOM as the export/measurement
  // source, but the frame stack is what the preview and print show.
  sheetFrame.classList.toggle("is-framed", multi);

  // Resolve the same logo file chain everywhere (own → artist → none); the
  // width/alignment in the resolved config are always this setlist's. The
  // sheet only reads `logo` for the header; no print markup or layout changes.
  renderSetlistSheet(
    sheet,
    { ...current, logo: resolveSetlistLogo(current, artists) },
    {
      logoUrl: logoSrc,
      grayscaleLogo: grayscaleLogoInput.checked,
      onLogoLayout: handleSheetLayout,
    },
  );
  renderSummary();

  if (multi) {
    renderPageFrames();
  } else {
    sheetPages.replaceChildren();
    renderedPageCount = 0;
    fitSheetToPage();
  }
}

/**
 * Re-paginates the multiple-page frame stack from the tall source sheet and
 * updates the meta label with the actual frame count.
 */
function renderPageFrames(): void {
  renderedPageCount = renderSheetPages(sheet, sheetPages, {
    previewScale: currentSheetScale(),
  });
  updateFitHint(1, false);
  syncSheetHeight();
}

/** Logo/fonts can change the measured header height; re-paginate when framed. */
function handleSheetLayout(): void {
  if (exporting) return;
  if (isMultiPage()) {
    renderPageFrames();
    return;
  }
  fitSheetToPage();
}

function fitPreview(): void {
  const available = Math.max(sheetScroll.clientWidth - 40, 0);
  if (available === 0) return;

  const scale = Math.min(1, Math.max(0.28, available / A4_WIDTH_PX));
  const rounded = Math.round(scale * 1000) / 1000;
  sheetScroll.style.setProperty("--sheet-scale", String(rounded));
  syncSheetHeight();
}

/**
 * Shrink the setlist table (via --sheet-fit zoom) until it fits the 271mm
 * content area of one A4 page. --sheet-fit also drives the print stylesheet, so
 * the paper output matches the preview. Never grows content, only shrinks down
 * to SHEET_FIT_MIN.
 *
 * The zoom is applied to `.sheet-table`, not to `#setlist-sheet`: the sheet is a
 * fixed A4 box, and zooming the box would scale the clipping boundary along
 * with the content, so no extra rows would ever become visible.
 *
 * Multiple-page mode never reaches this function: the callers render page
 * frames instead and report the actual frame count.
 */
function fitSheetToPage(): void {
  // Export holds the sheet in its full-height layout; the finally block refits
  // the preview once the DOM is restored.
  if (exporting) return;

  applySheetFit(1);

  const table = sheet.querySelector<HTMLTableElement>(".sheet-table");
  if (!table) {
    updateFitHint(1, false);
    syncSheetHeight();
    return;
  }

  // Start from the measured natural height, rounded down to whole percent, then
  // verify against the painted height. Zoom changes the pre-zoom layout width
  // (the table keeps 100% width), so the first estimate can be off by a step.
  //
  // `#setlist-sheet` is scaled by --sheet-scale in the preview, and the painted
  // rect includes that ancestor transform. The 271mm target is unscaled, so
  // divide the measured height by the preview scale; otherwise the required fit
  // changes with the window width and the overfull hint never fires.
  const target = A4_CONTENT_HEIGHT_PX;
  const previewScale = currentSheetScale();
  const tableHeight = (): number => table.getBoundingClientRect().height / previewScale;
  let fit = 1;

  if (tableHeight() > target + 1) {
    const required = target / tableHeight();
    fit = Math.min(1, Math.max(SHEET_FIT_MIN, Math.floor(required * 100) / 100));
    applySheetFit(fit);

    for (let i = 0; i < 12 && fit > SHEET_FIT_MIN; i += 1) {
      // Reading the rect forces a reflow, so each zoom step is measured.
      if (tableHeight() <= target + 1) break;
      fit = Math.max(
        SHEET_FIT_MIN,
        Math.round((fit - SHEET_FIT_STEP) * 1000) / 1000,
      );
      applySheetFit(fit);
    }
  }

  const overfull = tableHeight() > target + 1;
  updateFitHint(fit, overfull);
  syncSheetHeight();
}

function applySheetFit(fit: number): void {
  sheet.style.setProperty("--sheet-fit", String(fit));
}

function updateFitHint(fit: number, overfull: boolean): void {
  appliedSheetFit = fit;
  appliedSheetOverfull = overfull;
  if (isMultiPage()) {
    const pages = Math.max(1, renderedPageCount);
    previewMeta.textContent = `A4 · multiple pages · ${pages} ${
      pages === 1 ? "page" : "pages"
    }`;
    previewMeta.classList.remove("is-hint");
    return;
  }

  if (fit >= 0.999 && !overfull) {
    previewMeta.textContent = "A4 · 210 × 297 mm · black on white";
    previewMeta.classList.remove("is-hint");
    return;
  }

  // The label always mirrors the applied zoom, clamped to the 50% floor.
  const percent = Math.round(fit * 100);

  if (overfull) {
    previewMeta.textContent = `A4 · single page · auto-fit ${percent}% — still overfull; try multiple pages`;
    previewMeta.classList.add("is-hint");
    return;
  }

  const illegible = fit < LEGIBILITY_MIN_FIT;
  previewMeta.textContent = illegible
    ? `A4 · single page · auto-fit ${percent}% — try multiple pages`
    : `A4 · single page · auto-fit ${percent}%`;
  previewMeta.classList.toggle("is-hint", illegible);
}

function syncSheetHeight(): void {
  if (exporting) return;
  requestAnimationFrame(() => {
    if (exporting) return;
    const scale = currentSheetScale();
    // The frame stack is the visible preview in multiple mode; the tall sheet
    // is only the measurement/export source. Both are measured unscaled and
    // then multiplied by the preview scale for the clipping box.
    const target = isMultiPage() ? sheetPages : sheet;
    sheetFrame.style.height = `${Math.ceil(target.offsetHeight * scale)}px`;
  });
}

function currentSheetScale(): number {
  const raw = getComputedStyle(sheetScroll).getPropertyValue("--sheet-scale").trim();
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function isMultiPage(): boolean {
  return withPageModeDefaults(current?.page_mode) === "Multiple";
}

// ---------------------------------------------------------------------------
// Item interactions
// ---------------------------------------------------------------------------

function handleItemClick(event: MouseEvent): void {
  if (!(event.target instanceof Element)) return;

  const button = event.target.closest<HTMLButtonElement>("button[data-action]");
  if (!button || !itemList.contains(button) || !current) return;
  if (captureGuard()) return;

  const index = Number(button.dataset.index);
  if (!Number.isInteger(index)) return;

  switch (button.dataset.action) {
    case "up":
      moveItem(index, index - 1);
      break;
    case "down":
      moveItem(index, index + 1);
      break;
    case "remove":
      removeItem(index);
      break;
  }
}

/** Focused item action to restore after `renderItems` rebuilds the rows. */
interface ItemActionFocusTarget {
  index: number;
  action: string;
}

/**
 * Remembers a focused item action button before a rebuild. Null when focus is
 * not on one (drag reorder, or a pointer click in engines that do not focus
 * buttons), so only keyboard focus is ever moved.
 */
function captureItemActionFocus(): ItemActionFocusTarget | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLButtonElement) || !itemList.contains(active)) return null;
  const action = active.dataset.action;
  const index = Number(active.dataset.index);
  if (!action || !Number.isInteger(index)) return null;
  return { index, action };
}

/** Focuses `action` on the row now at `index`; false when missing or disabled. */
function focusItemAction(index: number, action: string): boolean {
  for (const button of itemList.querySelectorAll<HTMLButtonElement>("button[data-action]")) {
    if (Number(button.dataset.index) !== index || button.dataset.action !== action) continue;
    if (button.disabled) return false;
    button.focus();
    return true;
  }
  return false;
}

function moveItem(from: number, to: number): void {
  if (captureGuard()) return;
  if (!current || from < 0 || to < 0 || from >= current.items.length || to >= current.items.length) {
    return;
  }
  if (from === to) return;

  const focusTarget = captureItemActionFocus();
  const [item] = current.items.splice(from, 1);
  current.items.splice(to, 0, item);
  markDirty();
  renderItems();
  renderSheet();

  if (!focusTarget || focusTarget.index !== from) return;
  if (!focusItemAction(to, focusTarget.action)) {
    // At an edge the same action is disabled; fall back to the opposite move
    // on the moved row, then its summary (see focusSetlistItemSummary).
    const fallback = focusTarget.action === "up" ? "down" : "up";
    if (!focusItemAction(to, fallback)) focusSetlistItemSummary(to);
  }
}

function removeItem(index: number): void {
  if (captureGuard()) return;
  if (!current || index < 0 || index >= current.items.length) return;

  const focusTarget = captureItemActionFocus();
  current.items.splice(index, 1);
  markDirty();
  renderItems();
  renderSheet();

  if (!focusTarget || focusTarget.index !== index) return;
  // Summary of the row that took this place — not its remove button, which
  // keyboard re-activation would immediately delete. Empty list: Add break.
  if (current.items.length === 0) {
    if (!addBreakButton.disabled) addBreakButton.focus();
    return;
  }
  focusSetlistItemSummary(Math.min(index, current.items.length - 1));
}

function addBreak(): void {
  if (!current || captureGuard()) return;

  current.items.push({ Break: { duration_secs: 600, note: null, label: null } });
  markDirty();
  renderItems();
  renderSheet();

  const lastRow = itemList.lastElementChild;
  const duration = lastRow?.querySelector<HTMLInputElement>(
    'input[data-field="break-duration"]',
  );
  if (duration) {
    const details = lastRow?.querySelector("details");
    if (details) details.open = true;
    duration.focus();
    duration.select();
  }
}

function bindDragReorder(): void {
  let dragFrom: number | null = null;

  itemList.addEventListener("dragstart", (event) => {
    if (!(event.target instanceof Element)) return;
    // Never start a row drag from a control the user is trying to operate.
    if (event.target.closest("input, button, summary, a")) {
      event.preventDefault();
      return;
    }

    const row = event.target.closest<HTMLElement>(".item-row");
    if (!row) return;

    dragFrom = Number(row.dataset.index);
    row.classList.add("is-dragging");
    event.dataTransfer?.setData("text/plain", row.dataset.index ?? "");
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
    }
  });

  itemList.addEventListener("dragover", (event) => {
    if (!(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>(".item-row");
    if (!row) return;

    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "move";
    }
    for (const candidate of itemList.querySelectorAll(".item-row")) {
      candidate.classList.toggle("is-drop-target", candidate === row);
    }
  });

  itemList.addEventListener("dragleave", (event) => {
    if (!(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>(".item-row");
    row?.classList.remove("is-drop-target");
  });

  itemList.addEventListener("drop", (event) => {
    if (!(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>(".item-row");
    if (!row) return;

    event.preventDefault();
    const to = Number(row.dataset.index);
    const from = dragFrom;
    clearDragState();
    dragFrom = null;

    if (captureGuard()) return;
    if (from !== null && Number.isInteger(to) && from !== to) {
      moveItem(from, to);
    }
  });

  itemList.addEventListener("dragend", () => {
    clearDragState();
    dragFrom = null;
  });

  function clearDragState(): void {
    for (const row of itemList.querySelectorAll(".item-row")) {
      row.classList.remove("is-dragging", "is-drop-target");
    }
  }
}

// ---------------------------------------------------------------------------
// Song library
// ---------------------------------------------------------------------------

/**
 * Non-blocking duplicate-title warning (#31): a trimmed, case-insensitive
 * title match against a different song id resolved to the same artist as the
 * song being saved. The destination artist comes from the to-be-saved song
 * itself (`resolveArtistForSong`), so an artist scope warns within that
 * artist, while the Unfiled scope warns within the unfiled bucket (resolved
 * artist null) — or within the picked artist when an Unfiled-scope save files
 * the song under one. Editing without changing the title (case and
 * whitespace aside) stays silent, as does a match on the song itself.
 * Returns null when nothing matches; never blocks the save. `saved` adds the
 * post-save suffix; pre-save hints omit it.
 */
function duplicateTitleWarning(
  candidate: Pick<Song, "id" | "title" | "artist" | "artist_id">,
  saved = false,
): string | null {
  const key = candidate.title.trim().toLocaleLowerCase();
  if (!key) return null;
  const existing = songs.find((song) => song.id === candidate.id);
  if (existing && existing.title.trim().toLocaleLowerCase() === key) return null;
  const destination = resolveArtistForSong(candidate, artists);
  const destinationId = destination?.id ?? null;
  const matches = songs.filter(
    (song) =>
      song.id !== candidate.id &&
      (resolveArtistForSong(song, artists)?.id ?? null) === destinationId &&
      song.title.trim().toLocaleLowerCase() === key,
  );
  if (matches.length === 0) return null;
  const first = matches[0].title.trim() || candidate.title.trim();
  const bucket = destination ? `under ${artistLabel(destination)}` : "in Unfiled";
  const named =
    matches.length === 1
      ? `another song ${bucket} is already titled “${first}”`
      : `${matches.length} other songs ${bucket} already have the title “${first}”`;
  return `Warning: ${named}${saved ? " — saved anyway" : ""}.`;
}

/**
 * Live pre-save duplicate hint for the Add form (#31). The candidate id ""
 * never matches a cached song, and `artist` stays null so a stale picker id
 * resolves to Unfiled, mirroring the submit-time destination.
 */
function syncNewSongDuplicateHint(): void {
  const warning = duplicateTitleWarning({
    id: "",
    title: newSongTitle.value,
    artist: null,
    artist_id: activeScopeArtist()?.id ?? (newSongArtist.value || null),
  });
  newSongTitleHint.hidden = !warning;
  newSongTitleHint.textContent = warning ?? "";
}

async function handleSongSubmit(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (addingSong) return;
  if (blockLibraryActionWhileBusy()) return;
  if (!ensureBackend()) return;

  const title = newSongTitle.value.trim();
  if (!title) {
    setStatus("Song title is required.", "error");
    newSongTitle.focus();
    return;
  }

  const bpmRaw = newSongBpm.value.trim();
  const bpm = bpmRaw ? Number(bpmRaw) : null;
  if (bpm !== null && (!Number.isInteger(bpm) || bpm < 1 || bpm > 400)) {
    setStatus("BPM must be a whole number between 1 and 400.", "error");
    newSongBpm.focus();
    return;
  }

  const durationRaw = newSongDuration.value.trim();
  const duration = parseDuration(durationRaw);
  if (durationRaw && duration === null) {
    setStatus("Duration must use mm:ss, for example 4:30.", "error");
    newSongDuration.focus();
    return;
  }

  const scope = activeScopeArtist();
  const selectedArtist = scope ??
    (newSongArtist.value
      ? (artists.find((artist) => artist.id === newSongArtist.value) ?? null)
      : null);
  if (!scope && newSongArtist.value && !selectedArtist) {
    setStatus(
      "That artist is no longer available. Pick another artist and add the song again.",
      "error",
    );
    renderNewSongArtistOptions();
    return;
  }

  const song: Song = {
    id: newId(),
    title,
    artist: selectedArtist?.name.trim() || null,
    artist_id: selectedArtist?.id ?? null,
    bpm,
    key: trimmedOrNull(newSongKey.value),
    tuning: trimmedOrNull(newSongTuning.value),
    capo: trimmedOrNull(newSongCapo.value),
    duration_secs: duration,
    notes: trimmedOrNull(newSongNotes.value),
  };
  const duplicateWarning = duplicateTitleWarning(song, true);

  const addFormOwnedFocus =
    addFormOwnsFocus() ||
    (event.submitter instanceof HTMLElement && songForm.contains(event.submitter));

  try {
    addingSong = true;
    libraryWritesInFlight += 1;
    syncAddSongControls();

    await api.saveSong(song);
    // Capture focus ownership before reset/render; a user who moved to the
    // inline editor, search, or sort must not be pulled back to the Add title.
    pendingLibraryEditorFocus = null;
    const directEditorFocus = captureLibraryEditorFocus();
    const editorFocus =
      directEditorFocus ?? (isPageFocusLost() ? libraryEditor?.focusMemory ?? null : null);
    const restoreTitleFocus =
      addFormOwnsFocus() ||
      (addFormOwnedFocus && isPageFocusLost() && !editorFocus);
    songs.push(song);
    sortSongsByTitle();
    songForm.reset();
    renderNewSongArtistOptions();
    renderScopePicker();
    renderLanding();
    renderLibrary();
    // A song filed to an artist from the Unfiled scope leaves this scope on
    // save; name the destination so the row's disappearance is expected.
    const filedAway = !scope && selectedArtist;
    const addedMessage = filedAway
      ? `Added “${song.title}” to the library, filed under ${artistLabel(selectedArtist)}.`
      : `Added “${song.title}” to the library.`;
    setStatus(
      duplicateWarning ? `${duplicateWarning} ${addedMessage}` : addedMessage,
      duplicateWarning ? "warning" : "success",
    );
    if (restoreTitleFocus) {
      newSongTitle.focus();
    } else if (editorFocus && !restoreLibraryEditorFocus(editorFocus)) {
      pendingLibraryEditorFocus = editorFocus;
    }
  } catch (error) {
    setStatus(
      `Could not add “${song.title}” to the library: ${describeError(error)}`,
      "error",
    );
  } finally {
    addingSong = false;
    libraryWritesInFlight -= 1;
    syncAddSongControls();
  }
}

/** Locks the Add-to-library submit during an Add request, backup, restore, or paste batch. */
function syncAddSongControls(): void {
  const locked = addingSong || restoring || backingUp || pasteBusy;
  // Only an actual Add request keeps the editable form semantically busy.
  songForm.setAttribute("aria-busy", String(addingSong));
  if (addSongButton) {
    addSongButton.disabled = locked;
    addSongButton.textContent = addingSong ? "Adding…" : "Add song";
  }
}

function addFormOwnsFocus(): boolean {
  const active = document.activeElement;
  if (isPageFocusLost()) {
    // With an inline draft open, body focus usually means the editor was
    // disabled/rendered, not that the Add form owns the caret.
    return !libraryEditor;
  }
  return active !== null && songForm.contains(active);
}

/** Pasted lines under review, with the artist scope they were reviewed under. */
interface PasteReview {
  artistId: string;
  lines: string[];
  /** New titles as classified at review time, for divergence reporting. */
  reviewNewTitles: string[];
}

/** Preview classification of pasted lines against the active scope. */
interface PasteClassification {
  newTitles: string[];
  existingTitles: string[];
  blankCount: number;
}

/** Split the paste textarea into lines; a trailing newline adds no blank line. */
function pasteLines(): string[] {
  const value = pasteTitles.value;
  const lines = value.split(/\r\n|\r|\n/);
  if (value.endsWith("\n") || value.endsWith("\r")) lines.pop();
  return lines;
}

/**
 * Classifies pasted lines against the scoped library cache: trimmed,
 * case-insensitive title matches are existing, blank lines are ignored, and a
 * repeated new title counts as existing after its first occurrence.
 */
function classifyPasteTitles(lines: readonly string[]): PasteClassification {
  const seen = new Set(
    songs
      .filter((song) => songInScope(song))
      .map((song) => song.title.trim().toLocaleLowerCase()),
  );
  const newTitles: string[] = [];
  const existingTitles: string[] = [];
  let blankCount = 0;
  for (const line of lines) {
    const title = line.trim();
    if (!title) {
      blankCount += 1;
      continue;
    }
    const key = title.toLocaleLowerCase();
    if (seen.has(key)) {
      existingTitles.push(title);
      continue;
    }
    seen.add(key);
    newTitles.push(title);
  }
  return { newTitles, existingTitles, blankCount };
}

/** Paste refuses while a library write or an artist write is in flight. */
function pasteWriteBlock(): string | null {
  if (artistBusy) {
    return "Wait for the current artist request to finish before pasting titles.";
  }
  return libraryWriteGuard("pasting titles");
}

/** True while the paste form owns focus (mirrors `addFormOwnsFocus`). */
function pasteFormOwnsFocus(): boolean {
  const active = document.activeElement;
  if (isPageFocusLost()) {
    // With an inline draft open, body focus usually means the editor was
    // rendered, not that the paste form owns the caret.
    return !libraryEditor;
  }
  return active !== null && pasteForm.contains(active);
}

/** Shows the classification for one review and moves focus into the preview. */
function renderPastePreview(classification: PasteClassification, scope: Artist): void {
  const parts = [
    `${classification.newTitles.length} new`,
    `${classification.existingTitles.length} already in ${artistLabel(scope)}`,
  ];
  if (classification.blankCount > 0) {
    parts.push(
      `${classification.blankCount} blank ${classification.blankCount === 1 ? "line" : "lines"} ignored`,
    );
  }
  pasteSummary.textContent = `${parts.join(" · ")}.`;

  pasteNewWrap.hidden = classification.newTitles.length === 0;
  pasteNewList.replaceChildren(
    ...classification.newTitles.map((title) => el("li", undefined, title)),
  );
  pasteExistingWrap.hidden = classification.existingTitles.length === 0;
  pasteExistingList.replaceChildren(
    ...classification.existingTitles.map((title) => el("li", undefined, title)),
  );

  const newCount = classification.newTitles.length;
  pasteNewCount = newCount;
  // With nothing new, Cancel is the only action.
  pasteConfirmButton.hidden = newCount === 0;
  pasteConfirmButton.disabled = newCount === 0;
  pasteConfirmButton.textContent = `Add ${newCount} ${newCount === 1 ? "song" : "songs"}`;

  pastePreview.hidden = false;
  setStatus(pasteSummary.textContent ?? "", "info");
  pastePreview.focus();
}

/** Drops the pending review; the pasted text stays for editing or re-review. */
function hidePastePreview(): void {
  pendingPaste = null;
  pasteNewCount = 0;
  pastePreview.hidden = true;
}

function cancelPasteReview(): void {
  if (pasteBusy) {
    setStatus("Paste in progress — wait for it to finish.", "info");
    return;
  }
  hidePastePreview();
  pasteTitles.focus();
}

/** Validates the paste and shows its classification; nothing saves yet. */
function reviewPasteTitles(event: SubmitEvent): void {
  event.preventDefault();
  if (pasteBusy) return;
  if (blockLibraryActionWhileBusy()) return;
  const block = pasteWriteBlock();
  if (block) {
    setStatus(`Paste blocked — ${block}`, "error");
    return;
  }
  if (!ensureBackend()) return;

  const scope = activeScopeArtist();
  if (!scope) {
    setStatus(
      "Paste blocked — pick an artist scope first. New songs are filed under the active artist.",
      "error",
    );
    setlistArtistFilterSelect.focus();
    return;
  }

  const lines = pasteLines();
  const classification = classifyPasteTitles(lines);
  if (classification.newTitles.length === 0 && classification.existingTitles.length === 0) {
    setStatus("No titles to add — paste one title per line.", "error");
    pasteTitles.focus();
    return;
  }

  pendingPaste = { artistId: scope.id, lines, reviewNewTitles: classification.newTitles };
  renderPastePreview(classification, scope);
}

/**
 * Locks the paste inputs during a batch save. Confirm/Cancel stay enabled
 * (their handlers refuse with a status): disabling the focused Confirm would
 * drop focus to `<body>` for the whole batch. The 0-new preview state keeps
 * its disabled Confirm instead of being overridden here.
 */
function syncPasteControls(): void {
  pasteForm.setAttribute("aria-busy", String(pasteBusy));
  pasteTitles.disabled = pasteBusy;
  pasteReviewButton.disabled = pasteBusy;
  pasteConfirmButton.disabled = !pasteBusy && pasteNewCount === 0;
}

/**
 * Saves every still-new reviewed title through the single-Add `saveSong`
 * path, filed under the reviewed scope artist. Existing titles are skipped,
 * and one failed save never aborts the remaining titles.
 */
async function confirmPasteTitles(): Promise<void> {
  if (pasteBusy) {
    setStatus("Paste in progress — wait for it to finish.", "info");
    return;
  }
  if (!pendingPaste) return;
  const reviewedPaste = pendingPaste;
  if (blockLibraryActionWhileBusy()) return;
  const block = pasteWriteBlock();
  if (block) {
    setStatus(`Paste blocked — ${block}`, "error");
    return;
  }
  if (!ensureBackend()) return;

  const scope = activeScopeArtist();
  if (!scope || scope.id !== reviewedPaste.artistId) {
    hidePastePreview();
    setStatus("Paste blocked — the artist scope changed. Review the titles again.", "error");
    pasteTitles.focus();
    return;
  }

  // Re-classify at confirm: a title added singly since the review is existing
  // now, and one deleted since the review flips back to new.
  const { newTitles, existingTitles } = classifyPasteTitles(reviewedPaste.lines);
  const previewChanged =
    newTitles.length !== reviewedPaste.reviewNewTitles.length ||
    newTitles.some((title) => !reviewedPaste.reviewNewTitles.includes(title));
  if (newTitles.length === 0) {
    hidePastePreview();
    setStatus(
      `Nothing new to add — ${existingTitles.length} already in the library.`,
      "info",
    );
    pasteTitles.focus();
    return;
  }

  const pasteOwnedFocus = pasteForm.contains(document.activeElement);
  const added: string[] = [];
  const failures: Array<{ title: string; error: string }> = [];
  let editorFocus: LibraryEditorFocusTarget | null = null;
  let restorePasteFocus = false;
  pasteBusy = true;
  libraryWritesInFlight += 1;
  syncPasteControls();
  syncAddSongControls();
  try {
    // Rebuild rows so their actions render disabled for the whole batch.
    renderLibrary();
    pasteConfirmButton.textContent = `Adding ${newTitles.length} titles…`;
    setStatus(`Adding ${newTitles.length} titles…`);
    for (const title of newTitles) {
      const song: Song = {
        id: newId(),
        title,
        artist: scope.name.trim() || null,
        artist_id: scope.id,
        bpm: null,
        key: null,
        tuning: null,
        capo: null,
        duration_secs: null,
        notes: null,
      };
      try {
        const saved = await api.saveSong(song);
        songs.push(saved);
        added.push(saved.title);
      } catch (error) {
        failures.push({ title, error: describeError(error) });
      }
    }

    // Capture focus ownership before sort/render (handleSongSubmit
    // precedence): an inline editor, if one somehow holds focus, wins; only
    // the paste form's own focus or a lost caret restores to the textarea.
    pendingLibraryEditorFocus = null;
    const directEditorFocus = captureLibraryEditorFocus();
    editorFocus =
      directEditorFocus ?? (isPageFocusLost() ? libraryEditor?.focusMemory ?? null : null);
    restorePasteFocus =
      pasteFormOwnsFocus() || (pasteOwnedFocus && isPageFocusLost() && !editorFocus);

    let refreshFailed = false;
    let refreshError = "";
    try {
      if (added.length > 0) {
        sortSongsByTitle();
        renderLanding();
        renderLibrary();
      }
    } catch (error) {
      refreshFailed = true;
      refreshError = describeError(error);
    }
    hidePastePreview();
    if (failures.length === 0 && !refreshFailed) pasteTitles.value = "";

    // Split the skipped lines: pre-existing titles vs repeats of a new title
    // in the same paste (a repeat of a failed title was not added either).
    const attemptedKeys = new Set(newTitles.map((title) => title.toLocaleLowerCase()));
    const failedKeys = new Set(failures.map((failure) => failure.title.toLocaleLowerCase()));
    let repeatCount = 0;
    let failedRepeatCount = 0;
    for (const title of existingTitles) {
      const key = title.toLocaleLowerCase();
      if (!attemptedKeys.has(key)) continue;
      repeatCount += 1;
      if (failedKeys.has(key)) failedRepeatCount += 1;
    }
    const preExistingCount = existingTitles.length - repeatCount;
    const addedRepeatCount = repeatCount - failedRepeatCount;
    const notes: string[] = [];
    if (preExistingCount > 0) {
      notes.push(`Skipped ${preExistingCount} already in the library.`);
    }
    if (addedRepeatCount > 0) {
      notes.push(
        `Skipped ${addedRepeatCount} repeated ${addedRepeatCount === 1 ? "title" : "titles"}.`,
      );
    }
    if (failedRepeatCount > 0) {
      notes.push(
        `${failedRepeatCount} repeated ${failedRepeatCount === 1 ? "title" : "titles"} of failed saves ${failedRepeatCount === 1 ? "was" : "were"} not added.`,
      );
    }
    if (previewChanged) notes.push("The list changed since the preview.");
    const notesText = notes.length > 0 ? ` ${notes.join(" ")}` : "";

    if (refreshFailed) {
      setStatus(
        `Added ${added.length} ${added.length === 1 ? "song" : "songs"} under ${artistLabel(scope)}, but the library could not be refreshed: ${refreshError}. Review the titles again to check what was added.${notesText}`,
        "error",
      );
    } else if (failures.length === 0) {
      setStatus(
        `Added ${added.length} ${added.length === 1 ? "song" : "songs"} under ${artistLabel(scope)}.${notesText}`,
        "success",
        10000,
      );
    } else {
      const details = failures
        .map((failure) => `“${failure.title}” failed: ${failure.error}.`)
        .join(" ");
      setStatus(
        added.length === 0
          ? `Could not add any titles. ${details}${notesText}`
          : `Added ${added.length} of ${newTitles.length} titles. ${details}${notesText}`,
        "error",
      );
    }
  } catch (error) {
    // Last-resort guard for the batch/render path outside the per-title
    // catches; the cache only holds confirmed saves, so re-review is safe.
    setStatus(
      `Adding titles failed: ${describeError(error)}. Review the titles again before retrying.`,
      "error",
    );
  } finally {
    pasteBusy = false;
    libraryWritesInFlight -= 1;
    syncPasteControls();
    syncAddSongControls();
    if (pendingPaste && !pastePreview.hidden) {
      pasteConfirmButton.textContent = `Add ${pasteNewCount} ${pasteNewCount === 1 ? "song" : "songs"}`;
    }
    try {
      renderLibrary();
    } catch {
      // A refresh failure was already reported above; the next render recovers.
    }
  }
  if (editorFocus && !restoreLibraryEditorFocus(editorFocus)) {
    pendingLibraryEditorFocus = editorFocus;
  } else if (!editorFocus && restorePasteFocus) {
    pasteTitles.focus();
  }
}

function libraryEditorId(songId: string): string {
  return `song-editor-${songId}`;
}

function draftFromSong(song: Song): LibrarySongDraft {
  const record = song.artist_id
    ? artists.find((artist) => artist.id === song.artist_id)
    : undefined;
  // In an artist scope a legacy same-named row adopts the active artist on
  // save, so the dropdown starts there; in the Unfiled scope legacy text stays.
  const scope = activeScopeArtist();
  const ownerId = record?.id ?? scope?.id ?? "";
  const legacyArtist = ownerId ? "" : (song.artist?.trim() ?? "");

  return {
    title: song.title,
    artistId: ownerId,
    legacyArtist,
    keepLegacyArtist: !ownerId && Boolean(legacyArtist),
    key: song.key ?? "",
    tuning: song.tuning ?? "",
    capo: song.capo ?? "",
    bpm: song.bpm === null ? "" : String(song.bpm),
    duration: durationInputValue(song.duration_secs),
    notes: song.notes ?? "",
  };
}

/** Title used in editor statuses so a failure/discard names exactly one song. */
function libraryEditorLabel(editor: LibraryEditorState): string {
  const draftTitle = editor.draft.title.trim();
  if (draftTitle) return draftTitle;
  return songs.find((song) => song.id === editor.songId)?.title.trim() || "Untitled song";
}

/**
 * Opens the inline editor for one library row. Only one editor exists at a
 * time: opening another row discards the previous draft without touching the
 * cache, which is safe because edits are only persisted by Save. The draft is
 * kept in state so unrelated library re-renders cannot reset it.
 */
function openLibraryEditor(songId: string): void {
  if (blockLibraryActionWhileBusy()) return;

  const song = songs.find((entry) => entry.id === songId);
  if (!song) return;

  if (libraryEditor?.saving) {
    setStatus("Wait for the current song save to finish before editing another.", "info");
    return;
  }

  if (libraryEditor?.songId === songId) {
    focusLibraryEditor(songId);
    return;
  }

  const previous = libraryEditor;
  if (previous && (previous.retryPending || previous.invalidFields.size > 0)) {
    setStatus(`Discarded the failed edit for “${libraryEditorLabel(previous)}”.`, "info");
  }

  pendingLibraryEditorFocus = null;
  libraryEditor = {
    songId,
    draft: draftFromSong(song),
    saving: false,
    retryPending: false,
    invalidFields: new Set(),
    hiddenByFilter: false,
    focusMemory: null,
  };
  renderLibrary();
  focusLibraryEditor(songId);
}

/**
 * Tracks whether the open editor's row is visible. An idle editor whose row is
 * hidden is dropped during the same render, so clearing the filter cannot
 * resurrect it. A saving editor is left alone until the request resolves:
 * success closes it normally, while failure keeps the draft so clearing the
 * filter allows a retry.
 */
function reconcileLibraryEditor(ordered: Song[]): void {
  const editor = libraryEditor;
  if (!editor) return;

  const song = songs.find((entry) => entry.id === editor.songId);
  if (!song) {
    if (!editor.saving) {
      libraryEditor = null;
      pendingLibraryEditorFocus = null;
    }
    return;
  }

  const visible = ordered.some((entry) => entry.id === editor.songId);
  if (visible) {
    const wasHidden = editor.hiddenByFilter;
    editor.hiddenByFilter = false;
    if (!editor.saving && wasHidden && editor.retryPending) {
      setStatus(
        `Restored the failed edit for “${libraryEditorLabel(editor)}”. Retry Save.`,
        "info",
      );
    }
    return;
  }

  editor.hiddenByFilter = true;
  if (editor.saving) return;
  // A failed draft stays retry-pending even while hidden; further filter
  // renders must not silently discard it. Clearing the filter restores it.
  if (editor.retryPending) return;

  libraryEditor = null;
  pendingLibraryEditorFocus = null;
  setStatus(
    `Edit cancelled — “${libraryEditorLabel(editor)}” is hidden by the current search or filter.`,
    "info",
  );
}

/** Discards the open row draft and returns focus to that row's Edit button. */
function cancelLibraryEditor(songId: string): void {
  const editor = libraryEditor;
  if (!editor || editor.songId !== songId || editor.saving) return;
  if (editor.retryPending || editor.invalidFields.size > 0) {
    setStatus(`Discarded the failed edit for “${libraryEditorLabel(editor)}”.`, "info");
  }
  pendingLibraryEditorFocus = null;
  libraryEditor = null;
  renderLibrary();
  focusLibraryEditButton(songId);
}

function findLibraryEditor(songId: string): HTMLFormElement | null {
  for (const form of songListEl.querySelectorAll<HTMLFormElement>("form.song-item-editor")) {
    if (form.dataset.editSongId === songId) return form;
  }
  return null;
}

function focusLibraryEditor(songId: string): void {
  const input = findLibraryEditor(songId)?.querySelector<HTMLInputElement>("input");
  input?.focus();
}

/** Keeps focus in the library after a re-render; falls back to search when filtered out. */
function focusLibraryEditButton(songId: string): void {
  for (const button of songListEl.querySelectorAll<HTMLButtonElement>("button[data-edit-song-id]")) {
    if (button.dataset.editSongId === songId) {
      button.focus();
      return;
    }
  }
  songSearch.focus();
}

/** Focused library row action to restore after an unrelated library re-render. */
interface LibraryRowButtonFocusTarget {
  songId: string;
  actionIndex: number;
}

/** Remembers a focused row button (Add/Copy/Edit/Remove) before a re-render. */
function captureLibraryRowButtonFocus(): LibraryRowButtonFocusTarget | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLButtonElement) || !songListEl.contains(active)) return null;

  const row = active.closest<HTMLLIElement>("li.song-item");
  const songId = row
    ?.querySelector<HTMLButtonElement>("button[data-edit-song-id]")
    ?.dataset.editSongId;
  if (!row || !songId) return null;

  const actions = [...row.querySelectorAll<HTMLButtonElement>(".song-item-actions button")];
  const actionIndex = actions.indexOf(active);
  return actionIndex >= 0 ? { songId, actionIndex } : null;
}

/** Restores a remembered row button once its row is rebuilt and enabled. */
function restoreLibraryRowButtonFocus(target: LibraryRowButtonFocusTarget | null): boolean {
  if (!target) return false;
  for (const button of songListEl.querySelectorAll<HTMLButtonElement>("button[data-edit-song-id]")) {
    if (button.dataset.editSongId !== target.songId) continue;
    const action = button
      .closest("li.song-item")
      ?.querySelectorAll<HTMLButtonElement>(".song-item-actions button")[target.actionIndex];
    if (!action || action.disabled) return false;
    action.focus();
    return true;
  }
  return false;
}

/**
 * Focus is ours to restore only while the editor still owns it or the browser
 * dropped it to the page body. Any deliberate move to search/sort/Add form wins.
 */
function shouldRestoreEditorFocus(focusTarget: HTMLElement | null): boolean {
  const active = document.activeElement;
  return (
    active === null ||
    active === document.body ||
    active === document.documentElement ||
    active === focusTarget
  );
}

function isPageFocusLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active === document.documentElement;
}

/** Converts a focused editor element into a restorable descriptor. */
function libraryEditorFocusTargetFromElement(
  element: Element | null,
): LibraryEditorFocusTarget | null {
  if (!element) return null;

  const form = element.closest<HTMLFormElement>("form.song-item-editor");
  const songId = form?.dataset.editSongId;
  if (!form || !songId) return null;

  if (element instanceof HTMLInputElement) {
    const inputs = [...form.querySelectorAll<HTMLInputElement>("input")];
    const inputIndex = inputs.indexOf(element);
    if (inputIndex < 0) return null;
    return {
      kind: "input",
      songId,
      inputIndex,
      selectionStart: element.selectionStart,
      selectionEnd: element.selectionEnd,
      selectionDirection: element.selectionDirection,
    };
  }

  if (element instanceof HTMLSelectElement) {
    const selects = [...form.querySelectorAll<HTMLSelectElement>("select")];
    const selectIndex = selects.indexOf(element);
    if (selectIndex < 0) return null;
    return { kind: "select", songId, selectIndex };
  }

  if (element instanceof HTMLButtonElement && element.closest(".song-editor-actions")) {
    return {
      kind: "button",
      songId,
      action: element.type === "submit" ? "save" : "cancel",
    };
  }

  return null;
}

/** Remembers the focused inline-editor field/button before an unrelated render. */
function captureLibraryEditorFocus(): LibraryEditorFocusTarget | null {
  return libraryEditorFocusTargetFromElement(document.activeElement);
}

/** Restores a field/button and selection once its editor controls are enabled. */
function restoreLibraryEditorFocus(target: LibraryEditorFocusTarget): boolean {
  const editor = libraryEditor;
  if (!editor || editor.songId !== target.songId) return false;

  const form = findLibraryEditor(target.songId);
  if (!form) return false;

  const element =
    target.kind === "input"
      ? [...form.querySelectorAll<HTMLInputElement>("input")][target.inputIndex]
      : target.kind === "select"
        ? [...form.querySelectorAll<HTMLSelectElement>("select")][target.selectIndex]
        : form.querySelector<HTMLButtonElement>(
            target.action === "save"
              ? 'button[type="submit"]'
              : '.song-editor-actions button:not([type="submit"])',
          );
  if (!element || element.disabled) return false;

  element.focus();
  if (
    element instanceof HTMLInputElement &&
    target.kind === "input" &&
    target.selectionStart !== null &&
    target.selectionEnd !== null
  ) {
    try {
      element.setSelectionRange(
        target.selectionStart,
        target.selectionEnd,
        target.selectionDirection ?? undefined,
      );
    } catch {
      // Number inputs reject selection ranges; focus restoration still applies.
    }
  }
  return true;
}

/** Applies a deferred Add-success focus restore once save controls re-enable. */
function restorePendingLibraryEditorFocus(): void {
  const pending = pendingLibraryEditorFocus;
  if (!pending) return;
  if (!isPageFocusLost()) {
    pendingLibraryEditorFocus = null;
    return;
  }
  if (!libraryEditor || libraryEditor.songId !== pending.songId) {
    pendingLibraryEditorFocus = null;
    return;
  }
  if (restoreLibraryEditorFocus(pending)) {
    pendingLibraryEditorFocus = null;
  }
}

/** Locks every control in an inline editor while its upsert is in flight. */
function setLibraryEditorBusy(form: HTMLFormElement, busy: boolean): void {
  form.setAttribute("aria-busy", String(busy));
  for (const input of form.querySelectorAll<HTMLInputElement>("input")) {
    input.disabled = busy;
  }
  for (const select of form.querySelectorAll<HTMLSelectElement>("select")) {
    select.disabled = busy;
  }
  for (const button of form.querySelectorAll<HTMLButtonElement>("button")) {
    button.disabled = busy;
  }
  const saveButton = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (saveButton) {
    saveButton.textContent = busy ? "Saving…" : "Save";
  }
}

/**
 * Inline library editor with the same fields and bounds as "Add to library".
 * The form is a sibling of the row actions (never nested in a button), so Enter
 * saves through normal form submission; Escape cancels. Values come from the
 * state draft so re-renders cannot reset partially typed fields.
 */
function buildLibraryEditor(
  song: Song,
  state: LibraryEditorState,
): HTMLFormElement {
  const draft = state.draft;
  const form = el("form", "song-item-editor");
  form.id = libraryEditorId(song.id);
  form.dataset.editSongId = song.id;
  form.noValidate = true;
  form.setAttribute("aria-label", `Edit ${song.title} in the library`);

  const fields = el("div", "item-fields song-editor-fields");

  const titleField = textField("Title", draft.title, "Song title");
  titleField.element.classList.add("song-editor-wide");
  titleField.input.required = true;
  titleField.input.autocomplete = "off";
  const titleHint = el("span", "field-hint duplicate-title-hint song-editor-wide");
  titleHint.id = `${libraryEditorId(song.id)}-title-hint`;
  titleHint.hidden = true;
  titleField.input.setAttribute("aria-describedby", titleHint.id);

  // The dropdown works in every scope: saving moves the song to the chosen
  // artist (or files an Unfiled row) through the normal save path. An artist
  // scope has no "No artist" choice because saves require one.
  const editorScope = activeScopeArtist();
  const artistElement = el("label", "item-field song-editor-wide");
  artistElement.append(el("span", "item-field-label", "Artist"));
  const artistSelect = document.createElement("select");
  artistSelect.autocomplete = "off";
  renderArtistSelectOptions(artistSelect, draft, !editorScope);
  artistElement.append(artistSelect);
  const select = artistSelect;

  const keyField = textField("Key", draft.key, "Em");
  keyField.element.classList.add("song-editor-wide");
  keyField.input.maxLength = 12;
  keyField.input.autocomplete = "off";

  const tuningField = textField("Tuning", draft.tuning, "E Std");
  tuningField.input.maxLength = 24;
  tuningField.input.autocomplete = "off";

  const capoField = textField("Capo", draft.capo, "2");
  capoField.input.maxLength = 24;
  capoField.input.autocomplete = "off";

  const bpmField = numberField("BPM", null, 1, 400);
  bpmField.input.value = draft.bpm;

  const durationField = textField("Duration", draft.duration, "4:30");
  durationField.input.inputMode = "numeric";

  const notesField = textField("Comment", draft.notes, "Count-in, cue…");
  notesField.element.classList.add("song-editor-wide");
  notesField.input.maxLength = MAX_COMMENT_CHARS;
  notesField.input.autocomplete = "off";

  fields.append(
    titleField.element,
    titleHint,
    artistElement,
    keyField.element,
    tuningField.element,
    capoField.element,
    bpmField.element,
    durationField.element,
    notesField.element,
  );

  const fieldInputs: Record<LibrarySongDraftField, HTMLInputElement> = {
    title: titleField.input,
    key: keyField.input,
    tuning: tuningField.input,
    capo: capoField.input,
    bpm: bpmField.input,
    duration: durationField.input,
    notes: notesField.input,
  };
  for (const key of state.invalidFields) {
    markFieldInvalid(fieldInputs[key], true);
  }

  const rememberFocus = (event: Event): void => {
    const editor = libraryEditor;
    if (!editor || editor.songId !== song.id) return;
    const target = libraryEditorFocusTargetFromElement(
      event.target instanceof Element ? event.target : null,
    );
    if (target) editor.focusMemory = target;
  };
  form.addEventListener("focusin", rememberFocus);
  for (const input of Object.values(fieldInputs)) {
    for (const eventName of ["input", "keyup", "mouseup", "select"] as const) {
      input.addEventListener(eventName, rememberFocus);
    }
  }
  select.addEventListener("change", rememberFocus);
  select.addEventListener("change", () => {
    const editor = libraryEditor;
    if (!editor || editor.songId !== song.id || editor.saving) return;

    if (select.value === LEGACY_ARTIST_VALUE) {
      editor.draft.artistId = "";
      editor.draft.keepLegacyArtist = true;
    } else if (select.value === "") {
      editor.draft.artistId = "";
      editor.draft.keepLegacyArtist = false;
    } else {
      editor.draft.artistId = select.value;
      editor.draft.keepLegacyArtist = false;
    }
  });

  const updateDraft = (key: LibrarySongDraftField, input: HTMLInputElement): void => {
    input.addEventListener("input", () => {
      const editor = libraryEditor;
      if (!editor || editor.songId !== song.id || editor.saving) return;
      editor.draft[key] = input.value;
      if (editor.invalidFields.delete(key)) {
        markFieldInvalid(input, false);
      }
    });
  };

  updateDraft("title", titleField.input);
  updateDraft("key", keyField.input);
  updateDraft("tuning", tuningField.input);
  updateDraft("capo", capoField.input);
  updateDraft("bpm", bpmField.input);
  updateDraft("duration", durationField.input);
  updateDraft("notes", notesField.input);

  // Live pre-save duplicate hint (#31), mirroring the submit-time candidate.
  const syncDuplicateHint = (): void => {
    const editor = libraryEditor;
    if (!editor || editor.songId !== song.id) return;
    const selected = editor.draft.artistId
      ? (artists.find((artist) => artist.id === editor.draft.artistId) ?? null)
      : null;
    const warning = duplicateTitleWarning({
      id: song.id,
      title: titleField.input.value,
      artist:
        selected?.name.trim() ||
        (editor.draft.keepLegacyArtist
          ? trimmedOrNull(editor.draft.legacyArtist)
          : null),
      artist_id: selected?.id ?? null,
    });
    titleHint.hidden = !warning;
    titleHint.textContent = warning ?? "";
  };
  titleField.input.addEventListener("input", syncDuplicateHint);
  artistSelect.addEventListener("change", syncDuplicateHint);

  const actions = el("div", "song-editor-actions");
  const cancelButton = el("button", "btn btn-small", "Cancel");
  cancelButton.type = "button";
  const saveButton = el("button", "btn btn-small btn-primary", "Save");
  saveButton.type = "submit";
  actions.append(cancelButton, saveButton);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const state = libraryEditor;
    if (!state || state.songId !== song.id || state.saving) return;
    if (blockLibraryActionWhileBusy()) return;
    if (!ensureBackend()) return;

    const title = state.draft.title.trim();
    if (!title) {
      state.invalidFields.add("title");
      markFieldInvalid(titleField.input, true);
      setStatus("Song title is required.", "error");
      titleField.input.focus();
      return;
    }

    const bpmRaw = state.draft.bpm.trim();
    const bpm = bpmRaw ? Number(bpmRaw) : null;
    if (bpm !== null && (!Number.isInteger(bpm) || bpm < 1 || bpm > 400)) {
      state.invalidFields.add("bpm");
      markFieldInvalid(bpmField.input, true);
      setStatus("BPM must be a whole number between 1 and 400.", "error");
      bpmField.input.focus();
      return;
    }

    const durationRaw = state.draft.duration.trim();
    const duration = parseDuration(durationRaw);
    if (durationRaw && duration === null) {
      state.invalidFields.add("duration");
      markFieldInvalid(durationField.input, true);
      setStatus("Duration must use mm:ss, for example 4:30.", "error");
      durationField.input.focus();
      return;
    }

    // The dropdown drives filing/moving in every scope; a missing live record
    // is handled below by resetting to the scope/legacy fallback.
    const selectedArtist = state.draft.artistId
      ? (artists.find((artist) => artist.id === state.draft.artistId) ?? null)
      : null;
    if (state.draft.artistId && !selectedArtist) {
      // The record disappeared while this draft was open. In an artist scope
      // fall back to that scope's artist; in Unfiled keep legacy text if any.
      const fallbackScope = activeScopeArtist();
      state.draft.artistId = fallbackScope?.id ?? "";
      state.draft.keepLegacyArtist =
        !fallbackScope && Boolean(state.draft.legacyArtist.trim());
      setStatus(
        "That artist is no longer available. Pick another artist and save again.",
        "error",
      );
      renderLibrary();
      return;
    }
    const artistSnapshot =
      selectedArtist?.name.trim() ||
      (state.draft.keepLegacyArtist ? trimmedOrNull(state.draft.legacyArtist) : null);

    const edited: Song = {
      id: song.id,
      title,
      artist: artistSnapshot,
      artist_id: selectedArtist?.id ?? null,
      bpm,
      key: trimmedOrNull(state.draft.key),
      tuning: trimmedOrNull(state.draft.tuning),
      capo: trimmedOrNull(state.draft.capo),
      duration_secs: duration,
      notes: trimmedOrNull(state.draft.notes),
    };
    const duplicateWarning = duplicateTitleWarning(edited, true);

    const focusTarget =
      form.contains(document.activeElement) && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    state.retryPending = false;
    state.saving = true;
    setStatus(`Saving “${edited.title}”…`);
    setLibraryEditorBusy(form, true);
    libraryWritesInFlight += 1;
    void saveEditedLibrarySong(edited, state, focusTarget, duplicateWarning)
      .catch((error) => {
        // The song save itself is handled inside; this is a last-resort guard
        // for the follow-up offer/render path, which must not reject unseen.
        setStatus(
          `Updated “${edited.title}” in the library, but could not finish the setlist copy check: ${describeError(error)}.${duplicateWarning ? ` ${duplicateWarning}` : ""}`,
          "error",
        );
        if (isPageFocusLost()) focusLibraryEditButton(edited.id);
      })
      .finally(() => {
        libraryWritesInFlight -= 1;
        if (libraryEditor === state) {
          state.saving = false;
          const currentForm = findLibraryEditor(song.id) ?? form;
          setLibraryEditorBusy(currentForm, false);
          if (
            focusTarget &&
            currentForm.contains(focusTarget) &&
            shouldRestoreEditorFocus(focusTarget)
          ) {
            focusTarget.focus();
          }
        }
        restorePendingLibraryEditorFocus();
      });
  });

  cancelButton.addEventListener("click", () => {
    cancelLibraryEditor(song.id);
  });

  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      cancelLibraryEditor(song.id);
    }
  });

  form.append(fields, actions);
  syncDuplicateHint();
  setLibraryEditorBusy(form, state.saving);
  return form;
}

/**
 * Upserts the edited song under its stable id through the normal command, then
 * re-sorts and re-renders so the active search/sort/tuning filter still applies.
 * Feature 28 then offers once to update every matching in-scope setlist copy.
 */
async function saveEditedLibrarySong(
  edited: Song,
  state: LibraryEditorState,
  focusTarget: HTMLElement | null,
  duplicateWarning: string | null,
): Promise<void> {
  let saved: Song;
  try {
    saved = await api.saveSong(edited);
  } catch (error) {
    // Keep the editor/draft retryable (even while a filter hides the row). The
    // hint only appears when the row is currently filtered out; visibility
    // transitions replace this message with a restore notice.
    state.retryPending = true;
    const hint = state.hiddenByFilter ? " Clear the search or filter to retry." : "";
    setStatus(
      `Could not save “${edited.title.trim() || libraryEditorLabel(state)}” in the library: ${describeError(error)}${hint}`,
      "error",
    );
    return;
  }

  const index = songs.findIndex((song) => song.id === saved.id);
  const previousResolvedArtist =
    index >= 0 ? resolveArtistForSong(songs[index], artists) : null;
  const savedResolvedArtist = resolveArtistForSong(saved, artists);
  let baseStatus = `Updated “${saved.title}” in the library.`;
  if (savedResolvedArtist && previousResolvedArtist?.id !== savedResolvedArtist.id) {
    baseStatus = previousResolvedArtist
      ? `Moved “${saved.title}” to ${artistLabel(savedResolvedArtist)}.`
      : `Filed “${saved.title}” under ${artistLabel(savedResolvedArtist)}.`;
  }
  if (index >= 0) {
    songs[index] = saved;
  } else {
    songs.push(saved);
  }
  sortSongsByTitle();

  // A duplicate-title warning is announced exactly once, leading the
  // terminal status in the persistent "warning" kind; error outcomes keep
  // the error kind (already persistent) with the warning appended.
  const announce = (message: string, kind: "info" | "success" | "error"): void => {
    if (!duplicateWarning) {
      setStatus(message, kind);
      return;
    }
    setStatus(
      kind === "error" ? `${message} ${duplicateWarning}` : `${duplicateWarning} ${message}`,
      kind === "error" ? "error" : "warning",
    );
  };

  const closedEditor = libraryEditor === state;
  if (closedEditor) libraryEditor = null;
  // Decide before the library re-render replaces the focused Save control.
  const restoreEditorFocus =
    closedEditor && focusTarget !== null && shouldRestoreEditorFocus(focusTarget);
  const hiddenByFilter = state.hiddenByFilter;

  renderScopePicker();
  renderLanding();
  renderLibrary();

  // Only a save that actually closed its inline editor may offer propagation;
  // never stack the modal on another draft that somehow took over the row.
  // This initial status is terminal here, so it carries the warning once.
  if (!closedEditor) {
    announce(baseStatus, "success");
    return;
  }

  const plan = planLibrarySongPropagation(saved);
  const dirtySkipNote = plan.skipped
    ? `Skipped “${displaySetlistTitle(plan.skipped)}”: unsaved changes.`
    : "";
  const dialogWillFollow =
    plan.targets.length > 0 &&
    !hiddenByFilter &&
    !propagationBlockMessage(saved.title, true);

  if (dialogWillFollow) {
    // Replace the stale "Saving…" status before the dialog without carrying
    // the warning; the dialog outcome statuses announce it exactly once.
    setStatus(baseStatus, "success");
  }
  // Otherwise the terminal branch below is the only announcement.

  if (plan.targets.length === 0) {
    announce(
      `${baseStatus}${dirtySkipNote ? ` ${dirtySkipNote}` : ""}`,
      "success",
    );
    if (restoreEditorFocus) focusLibraryEditButton(saved.id);
    return;
  }

  if (hiddenByFilter) {
    announce(
      `Saved “${saved.title}” here only — clear search to review other copies.`,
      "info",
    );
    if (restoreEditorFocus) focusLibraryEditButton(saved.id);
    return;
  }

  const blocked = propagationBlockMessage(saved.title, true);
  if (blocked) {
    announce(blocked, "info");
    if (restoreEditorFocus) focusLibraryEditButton(saved.id);
    return;
  }

  const scope = activeScopeArtist();
  const count = plan.targets.length;
  const names = plan.targets.map((setlist) => displaySetlistTitle(setlist));
  const artistName = scope ? artistLabel(scope) : "this artist";
  const copyWord = count === 1 ? "copy" : "copies";
  const setlistWord = count === 1 ? "setlist" : "setlists";
  const restoreLibraryFocus = (): void => {
    focusLibraryEditButton(saved.id);
  };

  const confirmed = await showChoiceDialog({
    heading: `Update ${count} setlist ${copyWord}?`,
    body:
      `You changed “${saved.title}”. ${count} ${setlistWord} in ${artistName} ` +
      `still ${count === 1 ? "has" : "have"} the old gig copy: ${dialogRecordNames(names)}. ` +
      `Setlist copies are gig snapshots — they may have a different key, capo, or shortened notes on purpose.`,
    keepLabel: "Keep setlist copies",
    confirmLabel: `Update ${count} ${copyWord}`,
    restoreFocus: restoreLibraryFocus,
  });

  if (!confirmed) {
    announce(
      `Kept ${count} ${count === 1 ? "setlist copy" : "setlist copies"} unchanged. Library “${saved.title}” saved.${dirtySkipNote ? ` ${dirtySkipNote}` : ""}`,
      "info",
    );
    restoreLibraryFocus();
    return;
  }

  // A programmatic guard could appear while the modal is open; follow-up writes
  // never run behind one, even if the user chose Update.
  const lateBlock = propagationBlockMessage(saved.title, true);
  if (lateBlock) {
    announce(lateBlock, "info");
    restoreLibraryFocus();
    return;
  }

  // The dialog has closed, so the accepted write/render phase needs its own
  // lock against live library/editor mutations.
  let outcome: SetlistWriteOutcome = { updated: 0, failures: [], skipped: [] };
  propagationBusy = true;
  try {
    syncPropagationLock(true);
    outcome = await applyLibrarySongToSetlists(saved, plan.targets);
    sortSetlists();
    renderAll();
    await refreshLogoIfChanged();
    renderSheet();
    // Re-assert the lock after renders: logo/row renderers may otherwise
    // re-enable their own controls mid-phase.
    syncPropagationLock(true);
  } finally {
    // Clear the flag before unlocking: `renderLogoControls()` reads it, so the
    // release render must see the lock as already gone.
    propagationBusy = false;
    syncPropagationLock(false);
    // Do not yank focus if the user deliberately moved to search or a row
    // while the accepted writes were running.
    if (isPageFocusLost()) restoreLibraryFocus();
  }

  const skipNotes = [
    ...outcome.skipped.map((title) => `Skipped “${title}”: changed while updating.`),
    ...(dirtySkipNote ? [dirtySkipNote] : []),
  ];
  const skipSuffix = skipNotes.length > 0 ? ` ${skipNotes.join(" ")}` : "";

  if (outcome.failures.length > 0) {
    const details = outcome.failures
      .map(
        (failure) =>
          `“${failure.title}” failed: ${failure.error}. Open the library song and save it again, then choose Update.`,
      )
      .join(" ");
    announce(
      `Updated ${outcome.updated} of ${count} — ${details}${skipSuffix}`,
      "error",
    );
  } else if (outcome.skipped.length > 0) {
    announce(
      `Updated ${outcome.updated} of ${count} —${skipSuffix}`,
      "info",
    );
  } else {
    const updatedWord = outcome.updated === 1 ? "setlist" : "setlists";
    announce(
      `Updated “${saved.title}” in ${outcome.updated} ${updatedWord}. Gig edits there were overwritten.${skipSuffix}`,
      "success",
    );
  }
}

/** Saves a copy of a library song under a new id and a non-colliding “(copy)” title. */
async function duplicateLibrarySong(song: Song): Promise<void> {
  if (blockLibraryActionWhileBusy()) return;
  if (!ensureBackend()) return;

  const copy: Song = {
    ...song,
    id: newId(),
    title: duplicateSongTitle(song.title),
  };

  libraryWritesInFlight += 1;
  try {
    const saved = await api.saveSong(copy);
    songs.push(saved);
    sortSongsByTitle();
    renderScopePicker();
    renderLanding();
    renderLibrary();
    const sourceTitle = song.title.trim() || "Untitled song";
    setStatus(`Duplicated “${sourceTitle}” as “${saved.title}”.`, "success");
  } catch (error) {
    setStatus(`Could not duplicate song: ${describeError(error)}`, "error");
  } finally {
    libraryWritesInFlight -= 1;
  }
}

/** `Song` → `Song (copy)`, incrementing the suffix instead of stacking copies. */
function duplicateSongTitle(title: string): string {
  const trimmed = title.trim() || "Untitled song";
  const base = trimmed.replace(/\s+\(copy(?: \d+)?\)$/i, "").trim() || "Untitled song";
  const used = new Set(songs.map((entry) => entry.title));

  let candidate = `${base} (copy)`;
  let index = 2;
  while (used.has(candidate)) {
    candidate = `${base} (copy ${index})`;
    index += 1;
  }
  return candidate;
}

function addSongToSetlist(song: Song): void {
  if (blockLibraryActionWhileBusy()) return;
  if (captureGuard()) return;
  if (!current) return;

  // Reverse lookup (#29) can load a setlist from another artist without
  // switching scope; adding this scope's library songs to it would mix
  // libraries, so require the matching scope first.
  if (!setlistInScope(current)) {
    const setlistArtist = findArtistById(artists, normalizeArtistId(current.artist_id));
    const target = setlistArtist
      ? `the ${artistLabel(setlistArtist)} artist scope`
      : "the Unfiled scope";
    setStatus(
      `This setlist is outside the active scope — switch to ${target} to add songs to it.`,
      "error",
    );
    return;
  }

  // The add gate is inherent now (the scoped library only offers the scope's
  // songs); the refusal stays as a defensive guard for stale-cache edges.
  const scope = activeScopeArtist();
  if (scope && resolveArtistForSong(song, artists)?.id !== scope.id) {
    setStatus(
      `“${song.title}” is not by ${artistLabel(scope)} — switch artist scope to add it.`,
      "error",
    );
    return;
  }

  current.items.push({ Song: { ...song } });
  markDirty();
  renderItems();
  renderSheet();
  setStatus(`Added “${song.title}” to the running order.`, "success");
}

async function deleteLibrarySong(song: Song): Promise<void> {
  if (blockLibraryActionWhileBusy()) return;
  if (!ensureBackend()) return;
  if (libraryEditor?.songId === song.id && libraryEditor.saving) {
    setStatus("Wait for this song's save to finish before deleting it.", "info");
    return;
  }
  const confirmed = await showConfirmDialog({
    heading: "Remove song?",
    message: `Remove “${song.title}” from the library? Setlists keep their own copies.`,
    confirmLabel: "Remove",
    destructive: true,
  });
  if (!confirmed) {
    return;
  }

  // Snapshot the cached record before the delete writes; an unfiled
  // snapshot (`artist_id: None`) gets no Undo offer.
  const cachedSong = songs.find((entry) => entry.id === song.id) ?? song;
  const snapshot: Song = {
    ...cachedSong,
    artist_id: normalizeArtistId(cachedSong.artist_id),
  };
  const undoable = snapshot.artist_id !== null;

  libraryWritesInFlight += 1;
  try {
    await api.deleteSong(song.id);
    songs = songs.filter((entry) => entry.id !== song.id);
    if (libraryEditor?.songId === song.id) {
      libraryEditor = null;
      pendingLibraryEditorFocus = null;
    }
    if (undoable) {
      const title = displaySongTitle(snapshot);
      pushSessionUndo({
        label: `Undo delete of “${title}”`,
        deferredLogoFileNames: [],
        attempt: async (): Promise<SessionUndoAttempt> => {
          if (songs.some((entry) => entry.id === snapshot.id)) {
            return {
              message: `Skipped “${title}”: it exists again.`,
              kind: "info",
              pending: false,
            };
          }
          try {
            const saved = await api.saveSong({ ...snapshot });
            const existingIndex = songs.findIndex((entry) => entry.id === saved.id);
            if (existingIndex >= 0) {
              songs[existingIndex] = saved;
            } else {
              songs.push(saved);
            }
            sortSongsByTitle();
            renderAll();
            await refreshLogoIfChanged();
            return {
              message: `Restored “${title}”.`,
              kind: "success",
              pending: false,
            };
          } catch (error) {
            return {
              message: `Could not restore “${title}”: ${describeError(error)}. Undo again to retry.`,
              kind: "error",
              pending: true,
            };
          }
        },
      });
    }
    renderScopePicker();
    renderLanding();
    renderLibrary();
    setStatus(`Removed “${song.title}” from the library.`);
  } catch (error) {
    setStatus(`Could not remove song: ${describeError(error)}`, "error");
  } finally {
    libraryWritesInFlight -= 1;
  }
}

// ---------------------------------------------------------------------------
// Artists
// ---------------------------------------------------------------------------

/** Rebuilds the Add-to-library artist picker, keeping a still-valid selection. */
function renderNewSongArtistOptions(): void {
  // An artist scope auto-assigns the active artist: no dropdown. The Unfiled
  // scope restores it so new songs can be filed on save.
  const scope = activeScopeArtist();
  newSongArtistField.hidden = scope !== null;
  if (scope === null) {
    const selected = newSongArtist.value;
    renderArtistSelectOptions(newSongArtist, {
      artistId: artists.some((artist) => artist.id === selected) ? selected : "",
      legacyArtist: "",
      keepLegacyArtist: false,
    });
  }
  // Scope/selection changes move the duplicate destination; also covers the
  // cleared title after a successful Add (form reset fires no input event).
  syncNewSongDuplicateHint();
}

/**
 * Fills an artist `<select>` with every record and, when `allowUnfiled` is on
 * (Unfiled scope/add form), **No artist** plus an option that keeps legacy
 * text unchanged.
 */
function renderArtistSelectOptions(
  select: HTMLSelectElement,
  selection: { artistId: string; legacyArtist: string; keepLegacyArtist: boolean },
  allowUnfiled = true,
): void {
  const fragment = document.createDocumentFragment();
  if (allowUnfiled) {
    fragment.append(artistOption("", "No artist"));
  }

  for (const artist of artists) {
    fragment.append(artistOption(artist.id, artistLabel(artist)));
  }

  const legacy = allowUnfiled ? selection.legacyArtist.trim() : "";
  if (legacy) {
    fragment.append(artistOption(LEGACY_ARTIST_VALUE, `Keep text: “${legacy}”`));
  }

  select.replaceChildren(fragment);

  if (selection.artistId && artists.some((artist) => artist.id === selection.artistId)) {
    select.value = selection.artistId;
  } else if (legacy && selection.keepLegacyArtist) {
    select.value = LEGACY_ARTIST_VALUE;
  } else {
    select.value = "";
  }
}

function artistOption(value: string, label: string): HTMLOptionElement {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  return option;
}

/**
 * Drops a cached artist thumbnail blob URL so a deleted or replaced logo
 * file cannot linger in memory. The cache reloads lazily from storage on
 * the next render, so pruning is always safe.
 */
function pruneArtistThumbUrl(fileName: string | null | undefined): void {
  if (!fileName) return;
  artistThumbGenerations.set(
    fileName,
    (artistThumbGenerations.get(fileName) ?? 0) + 1,
  );
  const url = artistThumbUrls.get(fileName);
  if (url) {
    URL.revokeObjectURL(url);
    artistThumbUrls.delete(fileName);
  }
}

/**
 * Warms the landing thumbnail cache for a just-saved artist logo, so the next
 * card render paints the new image instead of loading it lazily. Failure is
 * non-fatal: `buildArtistThumb` retries on demand.
 */
async function warmArtistThumbUrl(fileName: string | null | undefined): Promise<void> {
  if (!fileName || artistThumbUrls.has(fileName)) return;
  const generation = artistThumbGenerations.get(fileName) ?? 0;

  let url: string | null = null;
  try {
    url = await storedLogoUrl(fileName);
    if ((artistThumbGenerations.get(fileName) ?? 0) !== generation) {
      URL.revokeObjectURL(url);
      url = null;
      return;
    }
    // A render may have cached the same file while this read was in flight.
    const existing = artistThumbUrls.get(fileName);
    if (existing) {
      URL.revokeObjectURL(url);
      url = null;
      return;
    }
    artistThumbUrls.set(fileName, url);
    url = null;
  } catch {
    // Never leak a blob URL when warming fails; the lazy path retries.
    if (url) URL.revokeObjectURL(url);
  }
}

/** Logo thumbnail. Rendered only through `<img src>` (never inline SVG). */
function buildArtistThumb(artist: Artist): HTMLSpanElement {  const thumb = el("span", "artist-thumb");
  const fileName = artist.logo.file_name;
  if (!fileName) {
    thumb.classList.add("is-empty");
    thumb.setAttribute("aria-hidden", "true");
    thumb.textContent = "—";
    return thumb;
  }

  const image = el("img", "artist-thumb-img");
  image.alt = "";
  thumb.append(image);

  const cached = artistThumbUrls.get(fileName);
  if (cached) {
    image.src = cached;
    return thumb;
  }

  const generation = artistThumbGenerations.get(fileName) ?? 0;
  void storedLogoUrl(fileName)
    .then((url) => {
      if ((artistThumbGenerations.get(fileName) ?? 0) !== generation) {
        URL.revokeObjectURL(url);
        return;
      }
      const existing = artistThumbUrls.get(fileName);
      if (existing) {
        URL.revokeObjectURL(url);
        if (image.isConnected) image.src = existing;
        return;
      }
      artistThumbUrls.set(fileName, url);
      if (image.isConnected) image.src = url;
    })
    .catch(() => {
      if ((artistThumbGenerations.get(fileName) ?? 0) !== generation) return;
      if (!image.isConnected) return;
      const existing = artistThumbUrls.get(fileName);
      if (existing) {
        image.src = existing;
        return;
      }
      image.remove();
      thumb.classList.add("is-empty");
      thumb.setAttribute("aria-hidden", "true");
      thumb.textContent = "—";
    });

  return thumb;
}

/**
 * Enters inline edit mode on the landing card with the artist's name and logo
 * image. The stored width/alignment ride along in `artistFormState.logo`
 * untouched but are not exposed (Feature 29). The draft lives in
 * `artistFormState` while the card rebuilds around it; entering a scope or
 * closing the landing page keeps the draft (backup/restore name the landing
 * screen until it is resolved).
 */
function startArtistEdit(artistId: string): void {
  if (enteringScope) {
    setStatus("Wait for the scope to finish opening.", "info");
    return;
  }
  if (blockDuringPropagation()) return;
  if (artistBusy || artistDeleting || landingBusy) {
    setStatus("Wait for the current artist request to finish before editing an artist.", "info");
    return;
  }
  if (artistLogoBusy || landingLogoBusy) {
    setStatus("Wait for the artist logo import to finish before editing an artist.", "info");
    return;
  }
  // A typed-but-unsubmitted create draft would be rebuilt away under the edit
  // form: refuse with a titled status until it is created or cleared.
  const createName = landingTypedName();
  if (createName || landingLogoFile || landingTransientLogos.size > 0) {
    setStatus(
      createName
        ? `Landing artist draft open — create “${createName}” or clear the New artist form before editing an artist.`
        : "Landing artist draft open — create the new artist or clear the form before editing an artist.",
      "error",
    );
    return;
  }
  if (restoring || backingUp) return;

  const artist = artists.find((entry) => entry.id === artistId);
  if (!artist) return;

  if (artistFormState.mode === "edit" && artistFormState.artistId === artistId) {
    const existing = landingCard.querySelector<HTMLInputElement>("#artist-edit-name");
    existing?.focus();
    existing?.select();
    maybeRetryPendingArtistLogoPin(artist);
    return;
  }

  discardArtistDraftLogos(artistFormState);
  artistFormState = {
    mode: "edit",
    artistId,
    name: artist.name,
    logo: { ...artist.logo },
    originalLogo: artist.logo.file_name,
    transientLogos: new Set(),
  };
  renderLanding();
  void showArtistStoredLogo(artist.logo.file_name);
  const nameInput = landingCard.querySelector<HTMLInputElement>("#artist-edit-name");
  nameInput?.focus();
  nameInput?.select();
  maybeRetryPendingArtistLogoPin(artist);
}

/**
 * Cancels the landing artist-edit draft and returns focus to that artist's
 * Edit button, so keyboard users stay in the management list.
 */
function cancelArtistEdit(artistId: string): void {
  if (blockDuringPropagation()) return;
  if (artistBusy) return;

  discardArtistDraftLogos(artistFormState);
  resetArtistForm();
  renderLanding();
  focusLandingArtistEdit(artistId);
}

/** Returns focus to one artist's Edit button on the landing card. */
function focusLandingArtistEdit(artistId: string): void {
  const row = landingCard.querySelector<HTMLLIElement>(`li[data-artist-id="${artistId}"]`);
  row?.querySelector<HTMLButtonElement>("[data-landing-edit]")?.focus();
}

/** Clears the form without deleting any logo file. */
function resetArtistForm(): void {
  invalidateArtistLogoPreview();
  artistFormState = createArtistFormState();
}

/** The live landing artist-edit form, if one is currently rendered. */
function landingArtistEditForm(): HTMLFormElement | null {
  return landingCard.querySelector<HTMLFormElement>('form[data-artist-edit]');
}

function syncLandingArtistFormControls(): void {
  const form = landingArtistEditForm();
  if (!form) return;
  const locked = artistBusy || landingBusy || restoring || backingUp;
  for (const control of form.querySelectorAll<HTMLInputElement>("input")) {
    control.disabled = locked;
  }
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (submit) submit.disabled = locked || artistLogoBusy;
  const cancel = form.querySelector<HTMLButtonElement>('[data-artist-edit-cancel]');
  if (cancel) cancel.disabled = locked;
  const remove = form.querySelector<HTMLButtonElement>('[data-artist-edit-remove-logo]');
  if (remove) remove.disabled = locked || !artistFormState.logo.file_name;
  form.setAttribute("aria-busy", String(artistBusy));
}

/** Refreshes the live edit-form logo preview from `artistFormState`. */
function refreshLandingArtistLogoPreview(): void {
  const preview = landingCard.querySelector<HTMLDivElement>("#artist-edit-logo-preview");
  if (!preview) return;
  paintArtistLogoPreview(preview);
}

/** Paints the artist-edit logo preview into an (attached or detached) node. */
function paintArtistLogoPreview(preview: HTMLDivElement): void {
  preview.replaceChildren();

  if (!artistFormState.logo.file_name) {
    preview.append(el("span", "artist-logo-preview-empty", "No logo"));
    return;
  }

  if (!artistLogoSrc) {
    preview.append(
      el(
        "span",
        "artist-logo-preview-empty",
        artistLogoPreviewFailed ? "No preview" : "Loading…",
      ),
    );
    return;
  }

  const image = el("img", "artist-logo-preview-img");
  image.src = artistLogoSrc;
  image.alt = "";
  preview.append(image);
}

/** Revokes the artist form preview URL and cancels any pending stored load. */
function invalidateArtistLogoPreview(): void {
  artistLogoRequestId += 1;
  artistLogoPreviewFailed = false;
  if (artistLogoSrc) {
    URL.revokeObjectURL(artistLogoSrc);
    artistLogoSrc = null;
  }
}

/** Shows a local object URL (fresh upload) in the form preview. */
function showArtistLogoPreview(url: string): void {
  invalidateArtistLogoPreview();
  artistLogoSrc = url;
  refreshLandingArtistLogoPreview();
}

/** Loads a stored logo into the form preview, ignoring stale requests. */
async function showArtistStoredLogo(fileName: string | null): Promise<void> {
  invalidateArtistLogoPreview();
  if (!fileName) {
    refreshLandingArtistLogoPreview();
    return;
  }

  const request = artistLogoRequestId;
  try {
    const url = await storedLogoUrl(fileName);
    if (request !== artistLogoRequestId) {
      URL.revokeObjectURL(url);
      return;
    }
    artistLogoSrc = url;
    refreshLandingArtistLogoPreview();
  } catch (error) {
    if (request === artistLogoRequestId) {
      artistLogoPreviewFailed = true;
      refreshLandingArtistLogoPreview();
      setStatus(`Could not load artist logo: ${describeError(error)}`, "error");
    }
  }
}

/**
 * Deletes draft-only logo files. The persisted `originalLogo` is always kept:
 * cancelling an edit must not remove the artist's saved logo.
 */
function discardArtistDraftLogos(state: ArtistFormState): void {
  const names = new Set(state.transientLogos);
  if (state.logo.file_name) names.add(state.logo.file_name);

  for (const name of names) {
    if (state.originalLogo && name === state.originalLogo) continue;
    pruneArtistThumbUrl(name);
    // A leftover file is harmless; never fail a UI reset over cleanup.
    void api.removeLogo(name).catch(() => undefined);
  }
}

/**
 * Persisted setlists of one artist that follow the live artist image: they have
 * no own logo file. These are the only candidates for Feature 30's Keep pin.
 * Setlists with their own logo, other artists, and Unfiled/dangling ids never
 * match. The open dirty setlist is included in the count; Keep pins it in its
 * draft when it still has no own logo (never auto-saving), or skips/reports it
 * when its draft owns a different file.
 */
function artistFollowerSetlists(artistId: string): Setlist[] {
  return setlists.filter(
    (setlist) =>
      normalizeArtistId(setlist.artist_id) === artistId &&
      setlist.logo.file_name === null,
  );
}

/** Stores the Edit-time retry for a retained old artist image (memory + localStorage). */
function rememberPendingArtistLogoPin(
  artistId: string,
  oldFileName: string,
  targets: readonly Setlist[],
): void {
  pendingArtistLogoPins.set(artistId, {
    artistId,
    oldFileName,
    targetIds: [...new Set(targets.map((target) => target.id))],
  });
  syncPendingArtistLogoPins();
}

/** Mirrors the in-memory retry map to device-local storage. */
function syncPendingArtistLogoPins(): void {
  if (pendingArtistLogoPins.size === 0) {
    clearPendingLogoPin();
  } else {
    writePendingLogoPins([...pendingArtistLogoPins.values()]);
  }
}

/** Clears retries (all, or only one artist's) from memory and localStorage. */
function clearPendingArtistLogoPin(artistId?: string): void {
  if (artistId === undefined) {
    pendingArtistLogoPins.clear();
  } else {
    pendingArtistLogoPins.delete(artistId);
  }
  syncPendingArtistLogoPins();
}

/**
 * Startup restore of the persisted retries. Corrupt storage reads as empty
 * (and is cleared by the reader); a record whose artist is gone is stale.
 */
function loadPendingArtistLogoPin(): void {
  let dropped = false;
  for (const stored of readPendingLogoPins()) {
    if (artists.some((artist) => artist.id === stored.artistId)) {
      pendingArtistLogoPins.set(stored.artistId, stored);
    } else {
      dropped = true;
    }
  }
  if (dropped) syncPendingArtistLogoPins();
}

/**
 * Current cache targets for a stored retry: the recorded ids that still belong
 * to the same artist and still have no own logo. Targets saved/pinned since the
 * failed Keep, or removed, drop out of the retry.
 */
function pendingArtistLogoPinTargets(record: PendingArtistLogoPin): Setlist[] {
  const ids = new Set(record.targetIds);
  return setlists.filter(
    (setlist) =>
      ids.has(setlist.id) &&
      normalizeArtistId(setlist.artist_id) === record.artistId &&
      setlist.logo.file_name === null,
  );
}

/** True while a retained old image is still needed by a pending Edit retry. */
function isPendingArtistLogoFile(fileName: string): boolean {
  for (const record of pendingArtistLogoPins.values()) {
    if (record.oldFileName === fileName) return true;
  }
  return false;
}

/**
 * Feature 30 guard matrix. The artist save that triggered the offer is already
 * counted in `libraryWritesInFlight` and has `artistBusy` set, so both are
 * allowed here. Everything else defers and leaves the replaced/removed artist
 * file in place for a later retry.
 */
function logoPropagationBlockMessage(
  artistName: string,
  triggeringArtistSave: boolean,
): string | null {
  if (exporting) {
    return `Export in progress — “${artistName}” saved here only. The old image is kept — open Edit to retry the choice after export.`;
  }
  const libraryBusy = triggeringArtistSave
    ? libraryWritesInFlight > 1
    : libraryWritesInFlight > 0;
  if (
    backingUp ||
    restoring ||
    artistDeleting ||
    propagationBusy ||
    undoBusy ||
    choiceDialogOpen ||
    landingBusy ||
    artistLogoBusy ||
    landingLogoBusy ||
    libraryBusy ||
    (artistBusy && !triggeringArtistSave)
  ) {
    return `“${artistName}” saved here only. Finish the current library/artist request. The old image is kept — open Edit to retry the choice.`;
  }
  return null;
}

/**
 * Feature 30 Keep: pins the pre-save artist file as each affected setlist's own
 * logo through one normal `save_setlist` per target. Each setlist keeps its own
 * width/alignment and display pixels. A dirty open setlist with no own logo is
 * pinned in its draft (never auto-saved); a dirty one with a different own logo
 * is skipped and reported. Every target is re-read from the cache before
 * writing. Accepted writes hold the Feature 28 `propagationBusy` lock.
 */
async function pinOldArtistLogoOnSetlists(
  artist: Artist,
  oldFileName: string,
  targets: Setlist[],
  removing: boolean,
  restoreFocus: () => void,
): Promise<void> {
  const skipped: Array<{ title: string; reason: "unsaved changes" | "changed while updating" }> = [];
  const failures: Array<{ title: string; error: string }> = [];
  let updated = 0;
  let draftPinnedTitle: string | null = null;
  const dirtyCurrentId = dirty && current ? current.id : null;

  propagationBusy = true;
  try {
    syncPropagationLock(true);
    // Keep the visible landing overlay inert after the choice dialog closes;
    // artistBusy alone leaves some landing chrome reachable.
    syncLandingInert();
    setStatus(`Restoring the old image on ${countLabel(targets.length, "setlist")}…`);
    for (const target of targets) {
      const title = displaySetlistTitle(target);
      if (dirtyCurrentId !== null && target.id === dirtyCurrentId && current) {
        if (normalizeArtistId(current.artist_id) !== artist.id) {
          // The draft moved to another artist after the pre-save snapshot; it
          // must not receive this artist's old image.
          skipped.push({ title, reason: "unsaved changes" });
          continue;
        }
        if (!current.logo.file_name) {
          // Pin the retained old image in the open draft only: never auto-save.
          current.logo.file_name = oldFileName;
          logoPreviewIsLocal = false;
          loadedLogoFileName = null;
          markDirty();
          renderLogoControls();
          renderSheet();
          await refreshLogoIfChanged();
          draftPinnedTitle = title;
        } else if (current.logo.file_name === oldFileName) {
          // A prior attempt (or the user) already pinned the same old image;
          // the draft only needs its normal Save.
          draftPinnedTitle = title;
        } else {
          // The draft diverged with its own different logo: never overwrite it.
          skipped.push({ title, reason: "unsaved changes" });
        }
        continue;
      }

      const liveTarget = setlists.find((setlist) => setlist.id === target.id);
      if (
        !liveTarget ||
        liveTarget !== target ||
        liveTarget.updated_at !== target.updated_at
      ) {
        skipped.push({ title, reason: "changed while updating" });
        continue;
      }

      const targetWasCurrent =
        !dirty && current?.id === target.id && current.updated_at === target.updated_at;
      try {
        const saved = await api.saveSetlist({
          ...target,
          logo: { ...target.logo, file_name: oldFileName },
        });
        updated += 1;
        const index = setlists.findIndex((setlist) => setlist.id === saved.id);
        // A newer cache entry that appeared during the write wins; never
        // resurrect a deleted setlist or clobber a concurrent edit.
        if (index >= 0 && setlists[index] === target) {
          setlists[index] = cloneSetlist(saved);
          if (targetWasCurrent && !dirty && current?.id === saved.id) {
            current = cloneSetlist(saved);
          }
        }
      } catch (error) {
        failures.push({ title, error: describeError(error) });
      }
    }

    sortSetlists();
    renderAll();
    await refreshLogoIfChanged();
    // Re-assert the lock after renders: logo/row renderers may otherwise
    // re-enable their own controls mid-phase.
    syncPropagationLock(true);

    const skipMessages = skipped.map(
      (entry) => `Skipped “${entry.title}”: ${entry.reason}.`,
    );
    const draftPinMessage = draftPinnedTitle
      ? `Keep the old image on “${draftPinnedTitle}” too — save that setlist to apply it.`
      : "";
    const retainedNote = "The old image is kept — open Edit to retry the choice.";
    const retained =
      failures.length > 0 || skipped.length > 0 || draftPinnedTitle !== null;

    if (failures.length > 0 || skipped.length > 0 || draftPinnedTitle !== null) {
      rememberPendingArtistLogoPin(artist.id, oldFileName, targets);
    } else {
      clearPendingArtistLogoPin(artist.id);
    }

    const artistOutcome = `“${artist.name}” ${removing ? "has no logo" : "uses the new logo"}.`;
    if (failures.length > 0) {
      const details = failures
        .map((failure) => `“${failure.title}” failed: ${failure.error}`)
        .join("; ");
      setStatus(
        `Updated ${updated} of ${targets.length} — ${details}. ${retainedNote}` +
          (draftPinMessage ? ` ${draftPinMessage}` : "") +
          (skipMessages.length > 0 ? ` ${skipMessages.join(" ")}` : ""),
        "error",
      );
    } else if (skipped.length > 0) {
      const keptPart =
        updated > 0
          ? `Kept the old image on ${updated} of ${targets.length} ${targets.length === 1 ? "setlist" : "setlists"} as ${updated === 1 ? "its" : "their"} own logo.`
          : "";
      setStatus(
        [keptPart, draftPinMessage, skipMessages.join(" "), retainedNote, artistOutcome]
          .filter(Boolean)
          .join(" "),
        updated > 0 ? "success" : "info",
      );
    } else if (draftPinnedTitle) {
      const keptPart =
        updated > 0
          ? `Kept the old image on ${countLabel(updated, "setlist")} as ${updated === 1 ? "its" : "their"} own logo.`
          : "";
      setStatus(
        [keptPart, draftPinMessage, artistOutcome].filter(Boolean).join(" "),
        "success",
      );
    } else {
      setStatus(
        `Kept the old image on ${countLabel(targets.length, "setlist")} as ${targets.length === 1 ? "its" : "their"} own logo. ${artistOutcome}`,
        "success",
      );
    }

    if (!retained && updated > 0 && !isPendingArtistLogoFile(oldFileName)) {
      pruneArtistThumbUrl(oldFileName);
      await api.removeLogo(oldFileName).catch(() => undefined);
    }
  } finally {
    propagationBusy = false;
    try {
      syncPropagationLock(false);
    } finally {
      // The landing overlay must be interactive before focus is restored;
      // otherwise focusing its Edit button is a no-op.
      syncLandingInert();
    }
    if (isPageFocusLost()) restoreFocus();
  }
}

/**
 * Feature 30 follow-up after a committed artist save. Addition (no old file)
 * and rename-only saves never prompt. A changed or removed non-null old file
 * offers Keep as the safe default; Follow writes zero setlists, Keep pins the
 * old file onto each affected setlist. The old file's deferred `remove_logo`
 * runs only after the choice/retry and only when the batch had no skips, draft
 * pin, or failures; a blocked offer stores a persisted Edit-time retry.
 */
async function finishArtistLogoChange(
  saved: Artist,
  oldFileName: string | null,
  hadOriginalLogo: boolean,
  candidateTargets: Setlist[],
  triggeringArtistSave: boolean,
  restoreFocus: () => void,
): Promise<void> {
  if (!oldFileName) {
    if (!hadOriginalLogo && saved.logo.file_name) {
      const count = candidateTargets.length;
      setStatus(
        count > 0
          ? `Updated the logo for “${saved.name}”. ${countLabel(count, "setlist")} now ${count === 1 ? "shows" : "show"} it.`
          : `Updated the logo for “${saved.name}”.`,
        "success",
      );
    } else {
      setStatus(
        `Updated artist “${saved.name}”. Songs and setlists show the new name without being rewritten.`,
        "success",
      );
    }
    return;
  }

  const removing = saved.logo.file_name === null;
  const targets = candidateTargets;
  const cleanupOldFile = async (): Promise<void> => {
    if (isPendingArtistLogoFile(oldFileName)) return;
    pruneArtistThumbUrl(oldFileName);
    await api.removeLogo(oldFileName).catch(() => undefined);
  };

  if (targets.length === 0) {
    clearPendingArtistLogoPin(saved.id);
    await cleanupOldFile();
    setStatus(
      removing
        ? `Removed the logo for “${saved.name}”.`
        : `Updated the logo for “${saved.name}”.`,
      "success",
    );
    return;
  }

  const blocked = logoPropagationBlockMessage(saved.name, triggeringArtistSave);
  if (blocked) {
    // The artist now shows the new state, but the old file is still on disk.
    // Remember it so opening this artist's Edit form offers the choice again.
    rememberPendingArtistLogoPin(saved.id, oldFileName, targets);
    setStatus(blocked, "info");
    return;
  }

  const count = targets.length;
  const countText = countLabel(count, "setlist");
  const names = targets.map(displaySetlistTitle);
  const theyWere = count === 1 ? "was" : "were";
  const theyNow = count === 1 ? "It now shows" : "They now show";
  const them = count === 1 ? "it" : "them";
  const theyStay = count === 1 ? "it stays" : "they stay";
  let useNew: boolean;
  try {
    useNew = await showChoiceDialog({
      heading: `Keep the old logo on ${countText}?`,
      body: removing
        ? `You removed the logo for “${saved.name}”. ${countText} ${theyWere} using the old image: ${dialogRecordNames(names)}. ${theyNow} “No logo yet”. Keep stores the old image as each setlist's own logo; otherwise ${theyStay} without one. Leaving ${them} without a logo deletes the old image if nothing else uses it. Setlists with their own logo are not affected.`
        : `You changed the logo for “${saved.name}”. ${countText} ${theyWere} using the old artist image: ${dialogRecordNames(names)}. ${theyNow} the new logo. Keep stores the old image as each setlist's own logo; later artist image changes won't update ${them}. Use new logo leaves ${them} following the live image and deletes the old image if nothing else uses it. Setlists with their own logo are not affected.`,
      keepLabel: `Keep old image on ${countText}`,
      confirmLabel: removing ? `Leave ${them} without a logo` : "Use new logo",
      restoreFocus,
    });
  } catch (error) {
    rememberPendingArtistLogoPin(saved.id, oldFileName, targets);
    setStatus(
      `Could not complete the logo choice for “${saved.name}”: ${describeError(error)}. The old image is kept — open Edit to retry the choice.`,
      "error",
    );
    return;
  }

  // `showChoiceDialog` resolves true for the explicit confirm (Use new /
  // Leave without) and false for the safe-default Keep. Never invert these
  // paths: Follow writes zero setlists, Keep pins the old file.
  if (useNew) {
    clearPendingArtistLogoPin(saved.id);
    await cleanupOldFile();
    setStatus(
      removing
        ? `Removed the logo for “${saved.name}”. ${countText} now ${count === 1 ? "shows" : "show"} “No logo yet”.`
        : `Updated the logo for “${saved.name}”. ${countText} now ${count === 1 ? "shows" : "show"} the new logo.`,
      "success",
    );
    return;
  }

  const lateBlock = logoPropagationBlockMessage(saved.name, triggeringArtistSave);
  if (lateBlock) {
    rememberPendingArtistLogoPin(saved.id, oldFileName, targets);
    setStatus(lateBlock, "info");
    return;
  }
  await pinOldArtistLogoOnSetlists(saved, oldFileName, targets, removing, restoreFocus);
}

/**
 * Feature 30 Edit-time retry for a retained old artist image. Opening (or
 * re-clicking) Edit for that artist offers the Keep/Follow choice again using
 * the stored old file and any recorded setlists that still follow the artist.
 * The record is cleared before the retry; a blocked/failed retry stores it.
 */
function maybeRetryPendingArtistLogoPin(artist: Artist): void {
  const pending = pendingArtistLogoPins.get(artist.id);
  if (!pending) return;
  clearPendingArtistLogoPin(artist.id);
  // The artist already points at the retained file: followers show it.
  if (artist.logo.file_name === pending.oldFileName) return;

  const targets = pendingArtistLogoPinTargets(pending);
  void finishArtistLogoChange(artist, pending.oldFileName, true, targets, false, () => {
    focusLandingArtistEdit(artist.id);
  }).catch((error: unknown) => {
    setStatus(
      `Could not retry the old artist image for “${artist.name}”: ${describeError(error)}.`,
      "error",
    );
  });
}

async function handleArtistSubmit(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (blockDuringPropagation()) return;
  if (artistBusy || artistDeleting) {
    setStatus("Wait for the current artist request to finish before saving.", "info");
    return;
  }
  if (artistLogoBusy) {
    setStatus("Wait for the artist logo import to finish before saving.", "info");
    return;
  }
  if (landingBusy || landingLogoBusy) {
    setStatus("Wait for the landing artist create to finish before saving.", "info");
    return;
  }
  if (blockLibraryActionWhileBusy()) return;
  if (!ensureBackend()) return;

  const nameInput = landingCard.querySelector<HTMLInputElement>("#artist-edit-name");
  if (!nameInput) return;
  const name = nameInput.value.trim();
  if (!name) {
    markFieldInvalid(nameInput, true);
    setStatus("Artist name is required.", "error");
    nameInput.focus();
    return;
  }
  markFieldInvalid(nameInput, false);

  const state = artistFormState;
  if (state.mode !== "edit" || !state.artistId) return;
  const artist: Artist = {
    id: state.artistId,
    name,
    logo: { ...state.logo },
  };
  // Snapshot the pre-save followers: Feature 30's affected definition keys off
  // the setlist cache before this artist save. Each target is re-read again
  // before its pin write, so a concurrent change still skips/reports.
  const followersBeforeSave = artistFollowerSetlists(state.artistId);

  artistBusy = true;
  libraryWritesInFlight += 1;
  // Lock the landing management buttons and the edit form without rebuilding
  // the card, so the failure path below keeps the user's focus in place.
  syncLandingManagementButtons();
  syncLandingArtistFormControls();
  setStatus(`Saving artist “${name}”…`);

  let savedArtistId: string | null = null;
  try {
    const saved = await api.saveArtist(artist);
    savedArtistId = saved.id;
    const index = artists.findIndex((entry) => entry.id === saved.id);
    if (index >= 0) {
      artists[index] = saved;
    } else {
      artists.push(saved);
    }
    artists.sort((left, right) => left.name.localeCompare(right.name));

    // A committed logo change (including an addition) supersedes any retained
    // old image awaiting an Edit-time retry; a rename leaves that retry alone.
    if (state.originalLogo !== saved.logo.file_name) {
      clearPendingArtistLogoPin(saved.id);
    }

    // Draft-only files can go now. The persisted `originalLogo` is deferred
    // until Feature 30's follow-vs-pin choice finishes: Keep needs to pin it
    // onto affected setlists after the save, so an early `remove_logo` would
    // delete the file before those writes could reference it.
    const oldFileName =
      state.originalLogo && state.originalLogo !== saved.logo.file_name
        ? state.originalLogo
        : null;
    for (const fileName of state.transientLogos) {
      if (fileName === saved.logo.file_name || fileName === oldFileName) continue;
      pruneArtistThumbUrl(fileName);
      // A leftover file is harmless; never fail a successful save over cleanup.
      void api.removeLogo(fileName).catch(() => undefined);
    }
    // Warm the replaced/added image so the next landing render paints it
    // without a lazy load; a rename keeps the existing cached entry.
    await warmArtistThumbUrl(saved.logo.file_name);

    resetArtistForm();
    renderNewSongArtistOptions();
    renderScopePicker();
    renderFileUnder();
    renderLogoControls();
    renderLibrary();
    // A rename can change legacy-text identity and counts; a logo edit can
    // change the resolved file shown by setlists without their own logo, so
    // always re-render the sheet before refreshing the resolved file.
    renderSummary();
    renderSheet();
    renderLanding();
    // Await the swap: a rename, logo change, or logo removal must show its
    // resolved preview (or fallback/placeholder) before the final status/focus.
    await refreshLogoIfChanged();

    await finishArtistLogoChange(
      saved,
      oldFileName,
      state.originalLogo !== null,
      followersBeforeSave,
      true,
      () => {
        if (savedArtistId) focusLandingArtistEdit(savedArtistId);
      },
    ).catch((error: unknown) => {
      setStatus(
        `Artist saved, but the logo follow-up could not complete: ${describeError(error)}.`,
        "error",
      );
    });
  } catch (error) {
    setStatus(`Could not save artist: ${describeError(error)}`, "error");
  } finally {
    artistBusy = false;
    libraryWritesInFlight -= 1;
    syncLandingManagementButtons();
    syncLandingArtistFormControls();
    // Focus only after the busy lock releases: the rebuilt row's Edit button is
    // disabled until here, so focusing it inside `try` was a no-op.
    if (savedArtistId) focusLandingArtistEdit(savedArtistId);
  }
}

async function handleArtistLogoFile(): Promise<void> {
  if (blockDuringPropagation()) return;
  const form = landingArtistEditForm();
  const fileInput = form?.querySelector<HTMLInputElement>("#artist-edit-logo-file");
  const file = fileInput?.files?.[0];
  if (fileInput) fileInput.value = "";
  if (!file) return;
  if (artistBusy || artistLogoBusy || artistDeleting || restoring || backingUp) {
    setStatus(
      "Wait for the current artist or logo request to finish before choosing another logo.",
      "info",
    );
    return;
  }
  if (landingBusy || landingLogoBusy) {
    setStatus(
      "Wait for the landing artist create to finish before choosing another logo.",
      "info",
    );
    return;
  }

  const allowed = ["image/png", "image/jpeg", "image/svg+xml"];
  if (!allowed.includes(file.type) && !/\.(png|jpe?g|svg)$/i.test(file.name)) {
    setStatus("Artist logo must be a PNG, JPEG, or SVG image.", "error");
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    setStatus("Artist logo must be 5 MiB or smaller.", "error");
    return;
  }
  if (!ensureBackend()) return;

  const state = artistFormState;
  const previousFileName = state.logo.file_name;
  artistLogoBusy = true;
  syncLandingArtistFormControls();
  setStatus(`Importing artist logo “${file.name}”…`);

  try {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      setStatus(`Could not read artist logo: ${describeError(error)}`, "error");
      return;
    }

    // The draft was cancelled or replaced while the file was being read.
    if (artistFormState !== state) return;

    const previewUrl = URL.createObjectURL(file);
    showArtistLogoPreview(previewUrl);
    const request = artistLogoRequestId;

    try {
      const storedName = await api.importLogo(bytes, file.name);
      if (request !== artistLogoRequestId || artistFormState !== state) {
        // The form moved on while the upload was in flight.
        void api.removeLogo(storedName).catch(() => undefined);
        URL.revokeObjectURL(previewUrl);
        return;
      }

      if (
        previousFileName &&
        previousFileName !== storedName &&
        previousFileName !== state.originalLogo
      ) {
        state.transientLogos.add(previousFileName);
      }
      state.logo.file_name = storedName;
      syncLandingArtistFormControls();
      refreshLandingArtistLogoPreview();
      setStatus("Artist logo imported.", "success");
    } catch (error) {
      // Keep the persisted/previous logo after a failed replacement.
      invalidateArtistLogoPreview();
      syncLandingArtistFormControls();
      refreshLandingArtistLogoPreview();
      if (state.logo.file_name) {
        void showArtistStoredLogo(state.logo.file_name);
      }
      setStatus(`Could not import artist logo: ${describeError(error)}`, "error");
    }
  } finally {
    artistLogoBusy = false;
    syncLandingArtistFormControls();
  }
}

function handleArtistLogoRemove(): void {
  if (blockDuringPropagation()) return;
  if (artistBusy) return;

  const fileName = artistFormState.logo.file_name;
  if (!fileName) return;

  if (fileName !== artistFormState.originalLogo) {
    artistFormState.transientLogos.add(fileName);
  }
  artistFormState.logo.file_name = null;
  invalidateArtistLogoPreview();
  syncLandingArtistFormControls();
  refreshLandingArtistLogoPreview();
  setStatus("Artist logo removed — save to apply.");
}

type ArtistUndoRefState = "pending" | "refiled" | "skipped";

interface ArtistUndoSongRef {
  kind: "song";
  snapshot: Song;
  /** Expected post-delete cache version (nulled save result, else snapshot). */
  expected: Song;
  state: ArtistUndoRefState;
}

interface ArtistUndoSetlistRef {
  kind: "setlist";
  snapshot: Setlist;
  /** Expected post-delete cache version (nulled save result, else snapshot). */
  expected: Setlist;
  state: ArtistUndoRefState;
}

type ArtistUndoRef = ArtistUndoSongRef | ArtistUndoSetlistRef;

interface ArtistUndoState {
  artistSnapshot: Artist;
  refs: ArtistUndoRef[];
  /** Open setlist whose `artist_id` this delete nulled from the artist, if any. */
  draftSetlistId: string | null;
  artistRestored: boolean;
}

function cloneArtist(artist: Artist): Artist {
  return { ...artist, logo: { ...artist.logo } };
}

function cloneSong(song: Song): Song {
  return { ...song, artist_id: normalizeArtistId(song.artist_id) };
}

/**
 * One artist-delete undo attempt (issue #53 slice 2, against the slice 1
 * `SessionUndoAttempt` contract): restore the artist first, then re-file
 * each still-pending referencing record whose cache entry still matches its
 * expected post-delete version. Skipped records resolve; failed writes stay
 * pending for a retry. Feature 30's pending-logo-pin retry is not recreated
 * (artist deletion cleared it, and stays cleared).
 */
async function attemptArtistUndo(
  state: ArtistUndoState,
): Promise<{ message: string; kind: "info" | "success" | "error" | "warning"; pending: boolean }> {
  const artistName = state.artistSnapshot.name;
  const skippedNotes: string[] = [];
  const failureNotes: string[] = [];
  const refiledSetlists: ArtistUndoSetlistRef[] = [];
  let wrote = false;

  libraryWritesInFlight += 1;
  try {
    if (!state.artistRestored) {
      let savedArtist: Artist;
      try {
        savedArtist = await api.saveArtist(cloneArtist(state.artistSnapshot));
      } catch (error) {
        return {
          message: `Could not restore artist “${artistName}”: ${describeError(error)}. Undo again to retry.`,
          kind: "error",
          pending: true,
        };
      }
      state.artistRestored = true;
      wrote = true;
      const restored = cloneArtist(savedArtist);
      const artistIndex = artists.findIndex((entry) => entry.id === restored.id);
      if (artistIndex >= 0) artists[artistIndex] = restored;
      else artists.push(restored);
      artists.sort((left, right) => left.name.localeCompare(right.name));
    }

    // Freshness re-read (spec rule 4): reload the persisted caches from the
    // backend once, after the artist is back, so interim edits/deletes are
    // seen even when they bypassed this frontend's cache. The open draft
    // (`current`, `dirty`, library editor) is not part of either cache and
    // is left untouched here.
    let listError: unknown = null;
    try {
      const [loadedSongs, loadedSetlists] = await Promise.all([
        api.listSongs(),
        api.listSetlists(),
      ]);
      songs = loadedSongs.map((song) => cloneSong(song));
      sortSongsByTitle();
      setlists = loadedSetlists.map((setlist) => ({
        ...setlist,
        items: normalizeSetlistItems(setlist.items),
        sheet_options: withSheetDefaults(setlist.sheet_options),
        page_mode: withPageModeDefaults(setlist.page_mode),
        target_runtime_secs: normalizeTargetRuntimeSecs(setlist.target_runtime_secs),
        artist_id: normalizeArtistId(setlist.artist_id),
      }));
      sortSetlists();
    } catch (error) {
      listError = error;
    }
    if (listError !== null) {
      if (wrote) {
        renderAll();
        await refreshLogoIfChanged();
      }
      return {
        message: `Restored artist “${artistName}”. Could not check the referencing records: ${describeError(listError)}. Undo again to retry.`,
        kind: "error",
        pending: true,
      };
    }

    for (const ref of state.refs) {
      if (ref.state !== "pending") continue;
      if (ref.kind === "song") {
        const title = displaySongTitle(ref.snapshot);
        const cached = songs.find((entry) => entry.id === ref.snapshot.id);
        if (!cached) {
          ref.state = "skipped";
          skippedNotes.push(`Skipped “${title}”: no longer exists.`);
          continue;
        }
        if (!recordsEqual(cloneSong(cached), ref.expected)) {
          ref.state = "skipped";
          skippedNotes.push(`Skipped “${title}”: changed since the delete.`);
          continue;
        }
        try {
          // Normal save path (no allowance): the restored artist satisfies
          // the mandatory-artist check, including the no-op re-save of a
          // record whose nulling originally failed.
          const saved = await api.saveSong(cloneSong(ref.snapshot));
          const savedSong = cloneSong(saved);
          const index = songs.findIndex((entry) => entry.id === savedSong.id);
          if (index >= 0) songs[index] = savedSong;
          else songs.push(savedSong);
          ref.state = "refiled";
          wrote = true;
        } catch (error) {
          failureNotes.push(`“${title}” failed: ${describeError(error)}.`);
        }
      } else {
        const title = displaySetlistTitle(ref.snapshot);
        const cached = setlists.find((entry) => entry.id === ref.snapshot.id);
        if (!cached) {
          ref.state = "skipped";
          skippedNotes.push(`Skipped “${title}”: no longer exists.`);
          continue;
        }
        if (!recordsEqual(cloneSetlist(cached), ref.expected)) {
          ref.state = "skipped";
          skippedNotes.push(`Skipped “${title}”: changed since the delete.`);
          continue;
        }
        try {
          const saved = await api.saveSetlist(cloneSetlist(ref.snapshot));
          const savedSetlist: Setlist = {
            ...saved,
            artist_id: normalizeArtistId(saved.artist_id),
            target_runtime_secs: normalizeTargetRuntimeSecs(saved.target_runtime_secs),
          };
          const index = setlists.findIndex((entry) => entry.id === savedSetlist.id);
          if (index >= 0) setlists[index] = savedSetlist;
          else setlists.push(savedSetlist);
          ref.state = "refiled";
          wrote = true;
          refiledSetlists.push(ref);
        } catch (error) {
          failureNotes.push(`“${title}” failed: ${describeError(error)}.`);
        }
      }
    }
    if (refiledSetlists.length > 0) sortSetlists();

    // Open-draft handling: a clean open setlist reloads from the restored
    // cache; a dirty draft whose artist was nulled solely by this delete
    // gets the assignment back in the draft only (still dirty, never
    // auto-saved); a draft filed elsewhere meanwhile is left alone.
    let draftTouched = false;
    let draftNote: string | null = null;
    for (const ref of refiledSetlists) {
      if (current && current.id === ref.snapshot.id && !dirty) {
        const cached = setlists.find((entry) => entry.id === ref.snapshot.id);
        if (cached) {
          current = cloneSetlist(cached);
          draftTouched = true;
        }
      }
    }
    if (
      state.draftSetlistId &&
      current &&
      current.id === state.draftSetlistId &&
      dirty &&
      !isPristineBlankDraft(current)
    ) {
      const draftArtistId = normalizeArtistId(current.artist_id);
      if (draftArtistId === null) {
        current.artist_id = state.artistSnapshot.id;
        draftTouched = true;
        draftNote = `Restored the artist assignment on the open draft “${displaySetlistTitle(current)}” — save to apply.`;
      } else if (draftArtistId !== state.artistSnapshot.id) {
        draftNote = `Skipped “${displaySetlistTitle(current)}”: open draft filed under another artist since the delete.`;
      }
    }

    if (wrote || draftTouched) {
      renderAll();
      await refreshLogoIfChanged();
    }

    let songTotal = 0;
    let songRefiled = 0;
    let setlistTotal = 0;
    let setlistRefiled = 0;
    for (const ref of state.refs) {
      if (ref.kind === "song") {
        songTotal += 1;
        if (ref.state === "refiled") songRefiled += 1;
      } else {
        setlistTotal += 1;
        if (ref.state === "refiled") setlistRefiled += 1;
      }
    }
    const clauses: string[] = [];
    if (songTotal > 0) clauses.push(`re-filed ${songRefiled} of ${songTotal} song${songTotal === 1 ? "" : "s"}`);
    if (setlistTotal > 0) clauses.push(`re-filed ${setlistRefiled} of ${setlistTotal} setlist${setlistTotal === 1 ? "" : "s"}`);
    let message =
      clauses.length > 0
        ? `Restored artist “${artistName}” and ${clauses.join(" and ")}.`
        : `Restored artist “${artistName}”.`;
    if (skippedNotes.length > 0) message += ` ${skippedNotes.join(" ")}`;
    if (failureNotes.length > 0) message += ` ${failureNotes.join(" ")} Undo again to retry.`;
    if (draftNote) message += ` ${draftNote}`;

    const pending = state.refs.some((ref) => ref.state === "pending");
    const kind =
      failureNotes.length > 0 || pending
        ? "error"
        : skippedNotes.length > 0 || draftNote?.startsWith("Skipped")
          ? "warning"
          : "success";
    return { message, kind, pending };
  } finally {
    libraryWritesInFlight -= 1;
  }
}

/**
 * Deletes an artist record and best-effort clears every song/setlist
 * `artist_id` that points at it through the unfiled allowance. Song `artist`
 * snapshots stay untouched, so the last name remains visible; the nulled
 * records land in the Unfiled scope, never in limbo.
 */
async function deleteArtist(artist: Artist): Promise<void> {
  if (enteringScope) {
    setStatus("Wait for the scope to finish opening.", "info");
    return;
  }
  if (artistBusy || artistDeleting || landingBusy) {
    setStatus("Wait for the current artist request to finish before deleting an artist.", "info");
    return;
  }
  if (artistLogoBusy || landingLogoBusy) {
    setStatus("Artist delete blocked — wait for the logo import to finish.", "info");
    return;
  }
  if (blockLibraryActionWhileBusy()) return;
  if (!ensureBackend()) return;

  // A concurrent song save/draft would be clobbered by the reference-clearing
  // loop (or could re-save a stale artist_id afterwards), so use the same guard
  // as Back up / Restore before taking the library snapshot.
  const libraryBlock = libraryWriteGuard("deleting an artist");
  if (libraryBlock) {
    setStatus(`Artist delete blocked — ${libraryBlock}`, "error");
    return;
  }

  const nulledSongCount = songs.filter((song) => song.artist_id === artist.id).length;
  const nulledSetlistCount = setlists.filter(
    (setlist) => normalizeArtistId(setlist.artist_id) === artist.id,
  ).length;

  // Undo snapshots before any write (slice 2): pre-null clones of the artist
  // and every referencing record, each paired with its expected post-delete
  // cache version (filled in by the nulling loop below; a failed nulling
  // keeps the unchanged snapshot). Records with no artist reference at
  // snapshot time are unfiled, had nothing to null, and stay out of the
  // re-file list — re-saving one would need the allowance undo must not use.
  const songUndoRefs: ArtistUndoSongRef[] = songs
    .filter((song) => song.artist_id === artist.id)
    .map((song) => ({
      kind: "song",
      snapshot: cloneSong(song),
      expected: cloneSong(song),
      state: "pending",
    }));
  const setlistUndoRefs: ArtistUndoSetlistRef[] = setlists
    .filter((setlist) => normalizeArtistId(setlist.artist_id) === artist.id)
    .map((setlist) => ({
      kind: "setlist",
      snapshot: cloneSetlist(setlist),
      expected: cloneSetlist(setlist),
      state: "pending",
    }));
  const songUndoById = new Map(songUndoRefs.map((ref) => [ref.snapshot.id, ref]));
  const setlistUndoById = new Map(setlistUndoRefs.map((ref) => [ref.snapshot.id, ref]));
  const undoState: ArtistUndoState = {
    artistSnapshot: cloneArtist(artist),
    refs: [...songUndoRefs, ...setlistUndoRefs],
    draftSetlistId:
      current && normalizeArtistId(current.artist_id) === artist.id ? current.id : null,
    artistRestored: false,
  };

  const confirmed = await showConfirmDialog({
    heading: "Delete artist?",
    message: `Delete artist “${artist.name}”? ${countLabel(nulledSongCount, "song")} and ${countLabel(nulledSetlistCount, "setlist")} will become unfiled.`,
    confirmLabel: "Delete",
    destructive: true,
  });
  if (!confirmed) return;

  const editingThis =
    artistFormState.mode === "edit" && artistFormState.artistId === artist.id;
  const failures: string[] = [];

  artistBusy = true;
  artistDeleting = true;
  libraryWritesInFlight += 1;
  renderLanding();
  // Lock library rows visually for the whole reference-clearing loop; handlers
  // also refuse through `blockLibraryActionWhileBusy`.
  renderLibrary();
  setStatus(`Deleting artist “${artist.name}”…`);

  try {
    for (const song of [...songs]) {
      if (song.artist_id !== artist.id) continue;
      try {
        // The nulled record is unfiled by definition: the allowance applies.
        const saved = await api.saveSong({ ...song, artist_id: null }, true);
        const index = songs.findIndex((entry) => entry.id === saved.id);
        if (index >= 0) songs[index] = saved;
        const undoRef = songUndoById.get(song.id);
        if (undoRef) undoRef.expected = cloneSong(saved);
      } catch (error) {
        failures.push(`song “${song.title}” (${describeError(error)})`);
      }
    }

    for (const setlist of [...setlists]) {
      if (normalizeArtistId(setlist.artist_id) !== artist.id) continue;
      try {
        const saved = await api.saveSetlist({ ...setlist, artist_id: null }, true);
        const cacheEntry: Setlist = {
          ...saved,
          artist_id: normalizeArtistId(saved.artist_id),
          target_runtime_secs: normalizeTargetRuntimeSecs(saved.target_runtime_secs),
        };
        const index = setlists.findIndex((entry) => entry.id === saved.id);
        if (index >= 0) setlists[index] = cacheEntry;
        const undoRef = setlistUndoById.get(setlist.id);
        if (undoRef) undoRef.expected = cloneSetlist(cacheEntry);
        // Key off the open draft's own assignment, not the cached record: a
        // dirty draft may have moved S to another artist (or onto A) since the
        // cache was saved. Never overwrite an unrelated dirty choice.
        if (
          current?.id === saved.id &&
          normalizeArtistId(current.artist_id) === artist.id
        ) {
          current.artist_id = null;
          if (!dirty) current = cloneSetlist(saved);
        }
      } catch (error) {
        failures.push(`setlist “${setlist.title}” (${describeError(error)})`);
      }
    }
    sortSetlists();

    try {
      await api.deleteArtist(artist.id);
    } catch (error) {
      // References may already be cleared; the artist record stays, so report
      // without pretending the delete succeeded.
      const detail =
        failures.length > 0
          ? ` References not cleared: ${summarizeRecords(failures)}.`
          : "";
      setStatus(`Could not delete artist: ${describeError(error)}.${detail}`, "error");
      renderAll();
      return;
    }

    artists = artists.filter((entry) => entry.id !== artist.id);
    clearPendingArtistLogoPin(artist.id);
    // The clear is keyed off the open draft itself, so it also covers a dirty
    // persisted draft whose cached record no longer points at A and drafts not
    // present in `setlists`. An unrelated draft assignment is preserved.
    if (current && normalizeArtistId(current.artist_id) === artist.id) {
      current.artist_id = null;
    }
    clearArtistDraftForDeletedArtist(artist.id, editingThis);
    // The deleted scope is gone: follow its records into the Unfiled scope, or
    // back to the landing page when nothing is unfiled. This fallback sets the
    // scope directly (never `enterScope`/`switchScope`), so it must not clear
    // this delete's fresh undo entry; the flag documents that carve-out for
    // slice 1's clear hooks and is reset in the `finally` below.
    preserveSessionUndoOnNextScopeClear = true;
    let fallbackNote = "";
    if (activeArtistId === artist.id) {
      if (unfiledCount() > 0) {
        activeArtistId = UNFILED_SCOPE;
        reselectCurrentInScope();
        fallbackNote = " Now in the Unfiled scope.";
      } else {
        activeArtistId = null;
        landingVisible = true;
        fallbackNote = " No unfiled records remain — choose an artist on the landing screen.";
      }
    }
    renderNewSongArtistOptions();
    renderAll();
    await refreshLogoIfChanged();

    if (artist.logo.file_name) {
      pruneArtistThumbUrl(artist.logo.file_name);
      // Logo removal is deferred to the undo entry below (slice 1 runs it
      // best-effort on expiry, after the caches settle); undo re-saves the
      // snapshot pointing at the same plain file name.
    }

    // The artist snapshot always re-saves under normal validation, so the
    // entry is offered even when some reference-nulling above failed.
    pushSessionUndo({
      label: `Undo delete of artist “${artist.name}”`,
      deferredLogoFileNames: artist.logo.file_name ? [artist.logo.file_name] : [],
      attempt: () => attemptArtistUndo(undoState),
    });

    const summary = `Deleted artist “${artist.name}”. ${countLabel(nulledSongCount, "song")} and ${countLabel(nulledSetlistCount, "setlist")} are now unfiled.${fallbackNote}`;
    if (failures.length > 0) {
      setStatus(
        `${summary} Some references could not be cleared: ${summarizeRecords(failures)}.`,
        "error",
      );
    } else {
      setStatus(summary, "success");
    }
  } catch (error) {
    setStatus(`Could not delete artist: ${describeError(error)}`, "error");
  } finally {
    preserveSessionUndoOnNextScopeClear = false;
    artistDeleting = false;
    artistBusy = false;
    libraryWritesInFlight -= 1;
    renderLanding();
    renderLibrary();
  }
}

/**
 * Points an open library-editor draft at its legacy snapshot after its artist
 * record disappears, so opening the editor never silently loses the text.
 */
function clearArtistDraftForDeletedArtist(artistId: string, editingThis: boolean): void {
  const editor = libraryEditor;
  if (editor?.draft.artistId === artistId) {
    const song = songs.find((entry) => entry.id === editor.songId);
    editor.draft.artistId = "";
    editor.draft.legacyArtist =
      song?.artist?.trim() ?? editor.draft.legacyArtist.trim();
    editor.draft.keepLegacyArtist = Boolean(editor.draft.legacyArtist);
  }

  if (!editingThis) return;
  discardArtistDraftLogos(artistFormState);
  resetArtistForm();
}

// ---------------------------------------------------------------------------
// Landing page + scope entry
// ---------------------------------------------------------------------------

/**
 * Enters an artist or Unfiled scope from the landing page. Follows the same
 * dirty-editor guard as the scope switcher; entering hides the overlay and
 * selects the first in-scope setlist (or a blank scope draft).
 */
async function enterScope(id: string): Promise<void> {
  if (enteringScope) return;
  if (blockDuringPropagation()) return;
  if (artistBusy) {
    setStatus("Wait for the current artist request to finish before entering a scope.", "info");
    return;
  }
  if (landingLogoBusy || artistLogoBusy) {
    setStatus("Wait for the logo import to finish before entering.", "info");
    return;
  }
  if (id !== UNFILED_SCOPE && !artists.some((artist) => artist.id === id)) return;
  if (backingUp || restoring) {
    setStatus(
      `Scope switch blocked — ${backingUp ? "backup" : "restore"} in progress. Wait for it to finish.`,
      "error",
    );
    return;
  }
  if (pasteBusy) {
    setStatus("Scope switch blocked — paste in progress. Wait for it to finish.", "error");
    return;
  }
  if (captureGuard()) return;
  if (dirty && !(await confirmDiscard())) return;

  enteringScope = true;
  landingCard.setAttribute("aria-busy", "true");
  for (const control of landingCard.querySelectorAll<
    HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >("button, input, select, textarea")) {
    control.disabled = true;
  }
  try {
    if (landingLogoFile) landingTransientLogos.add(landingLogoFile);
    landingLogoFile = null;
    discardLandingTransientLogos();
    landingShowCreate = false;
    activeArtistId = id;
    hidePastePreview();

    pendingLogoRemovals.clear();
    clearLogoPreview();
    const inScope = setlists.filter((setlist) => setlistInScope(setlist));
    current = inScope[0] ? cloneSetlist(inScope[0]) : blankDraftForScope();
    dirty = inScope.length === 0;
    // Resolve the first preview logo while the landing overlay still covers the
    // workspace, so create→enter never paints a placeholder frame underneath.
    if (backendAvailable) {
      await loadLogoForCurrent();
    }
    landingVisible = false;
    renderAll();
    fitPreview();
    // Landing scope entry expires every pending delete undo (issue #53).
    await clearSessionUndo();
  } finally {
    enteringScope = false;
    landingCard.removeAttribute("aria-busy");
    if (landingVisible) renderLanding();
  }

  const scope = activeScopeArtist();
  if (scope) await maybeOfferUnfiledAssignment(scope);
  // The overlay (and its focused control) is gone; land focus on the scope
  // switcher so keyboard users stay oriented.
  setlistArtistFilterSelect.focus();
}

/** Closes a reopened landing page without leaving the active scope. */
function closeLanding(): void {
  if (enteringScope) {
    setStatus("Wait for the scope to finish opening.", "info");
    return;
  }
  if (activeArtistId === null) return;
  if (blockDuringPropagation()) return;
  if (artistBusy || landingBusy) {
    setStatus("Wait for the current artist request to finish before closing.", "info");
    return;
  }
  if (artistLogoBusy || landingLogoBusy) {
    setStatus("Wait for the logo import to finish before closing.", "info");
    return;
  }
  if (landingLogoFile) landingTransientLogos.add(landingLogoFile);
  landingLogoFile = null;
  discardLandingTransientLogos();
  landingShowCreate = false;
  landingVisible = false;
  renderScopePicker();
  renderLanding();
  setlistArtistFilterSelect.focus();
}

/** Best-effort cleanup of staged landing logos no record references. */
function discardLandingTransientLogos(): void {
  for (const name of landingTransientLogos) {
    // A staged file adopted by a saved artist is still referenced; the backend
    // skips those, so this never deletes a live logo.
    void api.removeLogo(name).catch(() => undefined);
  }
  landingTransientLogos.clear();
}

/**
 * Traps keyboard focus inside the modal landing dialog (or an open choice
 * dialog): while either owns the screen, the header and workspace are `inert`,
 * so Tab cannot leave the overlay. The status line stays live for
 * announcements. Removing the attribute restores the background when the
 * overlay hides. Feature 30 also keeps a visible landing overlay inert during
 * accepted propagation writes, even after the choice dialog has closed.
 */
function syncLandingInert(): void {
  const locked = landingVisible || choiceDialogOpen;
  for (const node of document.querySelectorAll(".app-shell > header, .app-shell > main")) {
    if (locked) {
      node.setAttribute("inert", "");
    } else {
      node.removeAttribute("inert");
    }
  }
  if ((choiceDialogOpen || propagationBusy || undoBusy) && landingVisible) {
    landingOverlay.setAttribute("inert", "");
  } else {
    landingOverlay.removeAttribute("inert");
  }
}

/**
 * First-paint gate for startup: shows a busy landing dialog and marks the
 * header/workspace inert before the initial fetch and the Feature 29 migration
 * run. Nothing in the shell is bound yet, so the static editor must never look
 * clickable during that window.
 */
function showStartupGate(): void {
  landingVisible = true;
  landingOverlay.hidden = false;
  landingCard.setAttribute("aria-busy", "true");
  landingCard.replaceChildren(
    landingHeading("Preparing your library…"),
    landingSub("Loading artists, songs, and setlists."),
  );
  syncLandingInert();
}

function renderLanding(): void {
  // Stash the create-form name before the rebuild: cancel/delete/save paths
  // below rebuild the card, and the typed-but-unsubmitted name must survive.
  const liveNameInput = document.getElementById("landing-name");
  if (liveNameInput instanceof HTMLInputElement) {
    landingCreateNameDraft = liveNameInput.value;
  }
  landingOverlay.hidden = !landingVisible;
  landingCard.removeAttribute("aria-busy");
  syncLandingInert();
  if (!landingVisible) return;

  landingCard.replaceChildren(buildLandingCard());
  syncSessionUndoButton();
  // Move keyboard focus inside the dialog, but never steal it back while the
  // user is already working in the form (logo imports re-render the card), a
  // choice dialog owns focus, or an accepted propagation phase is running.
  if (
    !choiceDialogOpen &&
    !propagationBusy &&
    !undoBusy &&
    !landingCard.contains(document.activeElement)
  ) {
    landingCard.querySelector<HTMLElement>("button, input, select")?.focus();
  }
}

function buildLandingCard(): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const scoped = activeArtistId !== null;

  if (artists.length === 0) {
    fragment.append(
      landingHeading("Create your first artist"),
      landingSub("StageSheet is organized by artist. Create one to open its song library and setlists."),
      buildLandingCreateForm(),
      buildLandingBackupSection(),
    );
  } else {
    fragment.append(
      landingHeading("Choose an artist"),
      landingSub("Each artist has its own song library and setlists. Totals live here; the library badge counts the active scope."),
    );

    const list = el("ul", "landing-list");
    for (const artist of artists) {
      list.append(buildLandingArtistRow(artist));
    }
    const unfiled = unfiledCount();
    if (unfiled > 0) {
      list.append(buildLandingUnfiledRow(unfiled));
    }
    fragment.append(list);

    if (landingShowCreate) {
      fragment.append(buildLandingCreateForm());
    } else {
      const toggle = el("button", "btn", "New artist");
      toggle.type = "button";
      toggle.dataset.landingNewToggle = "true";
      toggle.disabled = artistBusy || artistDeleting || landingBusy || restoring || backingUp;
      toggle.addEventListener("click", () => {
        if (blockDuringPropagation()) return;
        landingShowCreate = true;
        renderLanding();
      });
      fragment.append(toggle);
    }
    fragment.append(buildLandingBackupSection());
  }

  // A landing-side artist delete pushes its undo entry while the workspace
  // (and its Undo button) sits inert behind this overlay; mirror the offer
  // here so it stays reachable. runSessionUndo dismisses the landing
  // without expiring the entry (see its landing branch).
  const landingUndo = el("button", "btn", "Undo");
  landingUndo.type = "button";
  landingUndo.id = "landing-undo-delete";
  landingUndo.hidden = true;
  fragment.append(landingUndo);

  if (scoped) {
    const close = el("button", "btn", "Back to workspace");
    close.type = "button";
    close.addEventListener("click", closeLanding);
    fragment.append(close);
  }
  return fragment;
}

/**
 * Backup section on the landing card (Feature 24): the same Back up / Restore
 * entry points as the retired library-pane fieldset, so restore works before
 * entering any scope. The card rebuilds from restored data via `renderAll`,
 * and the user then enters a scope. Buttons live on the card, so the
 * background `inert` scope does not block them.
 */
function buildLandingBackupSection(): HTMLElement {
  const section = el("section", "landing-backup");
  section.setAttribute("aria-labelledby", "landing-backup-heading");
  const heading = el("h3", undefined, "Backup");
  heading.id = "landing-backup-heading";
  const hint = el(
    "p",
    "landing-backup-hint",
    "One JSON file with every artist, song, setlist, and referenced logo image.",
  );
  hint.id = "landing-backup-hint";
  section.setAttribute("aria-describedby", "landing-backup-hint");
  const actions = el("div", "landing-backup-actions");
  const busy = backingUp || restoring;
  const backUpButton = el("button", "btn btn-small", "Back up");
  backUpButton.type = "button";
  backUpButton.id = "backup-export";
  backUpButton.disabled = busy;
  backUpButton.addEventListener("click", () => {
    void backUpLibrary();
  });
  const restoreButton = el("button", "btn btn-small", "Restore");
  restoreButton.type = "button";
  restoreButton.id = "backup-restore";
  restoreButton.disabled = busy;
  restoreButton.addEventListener("click", () => {
    void restoreLibrary();
  });
  actions.append(backUpButton, restoreButton);
  section.append(heading, hint, actions);
  return section;
}

function landingHeading(text: string): HTMLHeadingElement {
  const heading = el("h2", undefined, text);
  heading.id = "landing-title";
  return heading;
}

function landingSub(text: string): HTMLParagraphElement {
  return el("p", "landing-sub", text);
}

/**
 * Landing artist row: the workspace entry button plus per-row Edit/Delete
 * management. The edit form renders inline under the row while
 * `artistFormState` holds that artist's draft.
 */
function buildLandingArtistRow(artist: Artist): HTMLLIElement {
  const row = el("li", "landing-row");
  row.dataset.artistId = artist.id;
  const editing = artistFormState.mode === "edit" && artistFormState.artistId === artist.id;
  if (editing) row.classList.add("is-editing");

  const button = el("button", "landing-artist");
  button.type = "button";
  button.setAttribute("aria-label", `Open the ${artistLabel(artist)} workspace`);

  button.append(buildArtistThumb(artist));

  const info = el("div", "landing-artist-info");
  info.append(el("span", "landing-artist-name", artistLabel(artist)));
  const songCount = songs.filter(
    (song) => resolveArtistForSong(song, artists)?.id === artist.id,
  ).length;
  const setlistCount = setlists.filter(
    (setlist) => normalizeArtistId(setlist.artist_id) === artist.id,
  ).length;
  info.append(
    el(
      "span",
      "landing-artist-meta",
      `${countLabel(songCount, "song")} · ${countLabel(setlistCount, "setlist")}`,
    ),
  );
  button.append(info);

  button.addEventListener("click", () => {
    void enterScope(artist.id);
  });

  const manage = el("div", "landing-manage");
  const editButton = el("button", "icon-button");
  editButton.type = "button";
  editButton.dataset.landingEdit = artist.id;
  editButton.title = `Edit ${artistLabel(artist)}`;
  editButton.setAttribute("aria-label", `Edit artist ${artistLabel(artist)}`);
  editButton.setAttribute("aria-expanded", String(editing));
  editButton.append(editIcon());
  editButton.addEventListener("click", () => startArtistEdit(artist.id));

  const deleteButton = el("button", "icon-button", "✕");
  deleteButton.type = "button";
  deleteButton.title = `Delete ${artistLabel(artist)}`;
  deleteButton.setAttribute("aria-label", `Delete artist ${artistLabel(artist)}`);
  deleteButton.addEventListener("click", () => {
    void deleteArtist(artist);
  });

  const locked = artistBusy || artistDeleting || landingBusy || restoring || backingUp;
  editButton.disabled = locked;
  deleteButton.disabled = locked;
  manage.append(editButton, deleteButton);

  row.append(button, manage);
  if (editing) row.append(buildLandingArtistEditForm(artist));
  return row;
}

/** Locks the landing management buttons while an artist write owns the records. */
function syncLandingManagementButtons(): void {
  const locked = artistBusy || artistDeleting || landingBusy || restoring || backingUp;
  for (const button of landingCard.querySelectorAll<HTMLButtonElement>(".landing-manage button")) {
    button.disabled = locked;
  }
  const toggle = landingCard.querySelector<HTMLButtonElement>('[data-landing-new-toggle]');
  if (toggle) toggle.disabled = locked;
}

/**
 * Inline artist-edit form on the landing card: name, logo upload/remove, and
 * preview, with the shared artist validation. Width and alignment are
 * per-setlist display settings (Feature 29) and have no controls here; the
 * stored geometry is preserved untouched through `artistFormState.logo`.
 * Values live in `artistFormState`, so card rebuilds (logo imports, busy
 * locks) never reset partially typed fields.
 */
function buildLandingArtistEditForm(artist: Artist): HTMLFormElement {
  const state = artistFormState;
  const form = el("form", "artist-form");
  form.dataset.artistEdit = artist.id;
  form.noValidate = true;
  form.setAttribute("aria-label", `Edit artist ${artistLabel(artist)}`);

  const title = el("h3", undefined, "Edit artist");
  form.append(title);

  const nameField = el("label", "field");
  nameField.htmlFor = "artist-edit-name";
  const nameText = el("span", "field-label", "Name");
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.id = "artist-edit-name";
  nameInput.required = true;
  nameInput.autocomplete = "off";
  nameInput.value = state.name;
  nameField.append(nameText, nameInput);
  form.append(nameField);

  const previewRow = el("div", "artist-logo-preview-row");
  const preview = el("div", "artist-logo-preview");
  preview.id = "artist-edit-logo-preview";
  preview.setAttribute("aria-hidden", "true");
  const removeButton = el("button", "btn btn-small btn-danger", "Remove logo");
  removeButton.type = "button";
  removeButton.dataset.artistEditRemoveLogo = artist.id;
  previewRow.append(preview, removeButton);
  form.append(previewRow);

  const fileField = el("label", "field");
  fileField.htmlFor = "artist-edit-logo-file";
  fileField.append(
    el("span", "field-label", "Logo (PNG, JPEG, SVG · max 5 MiB)"),
  );
  const fileInput = document.createElement("input");
  fileInput.id = "artist-edit-logo-file";
  fileInput.type = "file";
  fileInput.accept = "image/png,image/jpeg,image/svg+xml";
  fileField.append(fileInput);
  form.append(fileField);

  const actions = el("div", "artist-form-actions");
  const cancelButton = el("button", "btn btn-small", "Cancel");
  cancelButton.type = "button";
  cancelButton.dataset.artistEditCancel = artist.id;
  const submitButton = el("button", "btn btn-small btn-primary", "Save artist");
  submitButton.type = "submit";
  actions.append(cancelButton, submitButton);
  form.append(actions);

  // Populate the preview and busy state from `artistFormState` like the
  // retired pane form did after a render. The form is still detached here, so
  // paint/sync run against the built nodes directly.
  paintArtistLogoPreview(preview);
  form.setAttribute("aria-busy", String(artistBusy));

  nameInput.addEventListener("input", () => {
    artistFormState.name = nameInput.value;
    if (nameInput.classList.contains("is-invalid")) {
      markFieldInvalid(nameInput, false);
    }
  });
  cancelButton.addEventListener("click", () => cancelArtistEdit(artist.id));
  fileInput.addEventListener("change", () => {
    void handleArtistLogoFile();
  });
  removeButton.addEventListener("click", handleArtistLogoRemove);
  form.addEventListener("submit", (event) => {
    void handleArtistSubmit(event);
  });
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      // Cancel the draft without closing a reopened landing page underneath.
      event.preventDefault();
      event.stopPropagation();
      cancelArtistEdit(artist.id);
    }
  });

  return form;
}

function buildLandingUnfiledRow(count: number): HTMLLIElement {
  const row = el("li", "landing-row");
  const button = el("button", "landing-artist landing-unfiled");
  button.type = "button";
  button.setAttribute("aria-label", `Open the Unfiled workspace, ${countLabel(count, "record")}`);
  button.append(el("span", "artist-thumb is-empty", "—"));
  const info = el("div", "landing-artist-info");
  info.append(el("span", "landing-artist-name", "Unfiled"));
  info.append(el("span", "landing-artist-meta", `${countLabel(count, "record")} with no artist`));
  button.append(info);
  button.addEventListener("click", () => {
    void enterScope(UNFILED_SCOPE);
  });
  row.append(button);
  return row;
}

/**
 * Landing-page artist creation: name plus logo upload/remove and preview, with
 * the shared artist validation. Width and alignment are per-setlist display
 * settings (Feature 29), so the form has no size controls and a new artist
 * saves the defaults. Creating enters the new artist's scope immediately.
 */
function buildLandingCreateForm(): HTMLFormElement {
  const form = el("form", "landing-form");
  form.noValidate = true;
  form.setAttribute("aria-label", "New artist");

  const nameId = "landing-name";
  const nameLabel = document.createElement("label");
  nameLabel.className = "field";
  const nameText = el("span", "field-label", "Name");
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.id = nameId;
  nameInput.required = true;
  nameInput.autocomplete = "off";
  nameInput.value = landingCreateNameDraft;
  nameLabel.append(nameText, nameInput);

  const preview = el("div", "landing-logo-preview");
  preview.setAttribute("aria-hidden", "true");
  refreshLandingLogoPreview(preview);

  const removeButton = el("button", "btn btn-small btn-danger", "Remove logo");
  removeButton.type = "button";
  removeButton.id = "landing-logo-remove";
  removeButton.disabled = !landingLogoFile || landingBusy || landingLogoBusy;
  removeButton.addEventListener("click", handleLandingLogoRemove);
  const previewRow = el("div", "artist-logo-preview-row");
  previewRow.append(preview, removeButton);

  const fileId = "landing-logo-file";
  const fileLabel = document.createElement("label");
  fileLabel.className = "field";
  fileLabel.append(el("span", "field-label", "Logo (PNG, JPEG, SVG · max 5 MiB)"));
  const fileInput = document.createElement("input");
  fileInput.id = fileId;
  fileInput.type = "file";
  fileInput.accept = "image/png,image/jpeg,image/svg+xml";
  fileLabel.append(fileInput);

  const submit = el("button", "btn btn-primary", "Create artist");
  submit.type = "submit";
  submit.disabled = landingBusy;

  fileInput.addEventListener("change", () => {
    void handleLandingLogoFile(fileInput, preview);
  });
  nameInput.addEventListener("input", () => {
    if (nameInput.classList.contains("is-invalid")) markFieldInvalid(nameInput, false);
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void handleLandingCreate(nameInput, submit);
  });

  form.append(nameLabel, previewRow, fileLabel, submit);
  return form;
}

/** Keeps the create-form Remove button aligned with the staged logo/busy state. */
function syncLandingCreateLogoControls(): void {
  const button = document.getElementById("landing-logo-remove");
  if (!(button instanceof HTMLButtonElement)) return;
  button.disabled = !landingLogoFile || landingBusy || landingLogoBusy;
}

function refreshLandingLogoPreview(preview: HTMLElement): void {
  // The previous render's blob URL is replaced below; revoke it first so
  // repeated landing renders cannot leak object URLs.
  const previous = preview.querySelector<HTMLImageElement>("img");
  if (previous?.src.startsWith("blob:")) URL.revokeObjectURL(previous.src);
  preview.replaceChildren();
  if (!landingLogoFile) {
    preview.append(el("span", "artist-logo-preview-empty", "No logo"));
    return;
  }
  const image = el("img", "artist-logo-preview-img");
  image.alt = "";
  preview.append(image);
  void storedLogoUrl(landingLogoFile)
    .then((url) => {
      if (image.isConnected) image.src = url;
    })
    .catch(() => {
      if (!image.isConnected) return;
      image.remove();
      preview.append(el("span", "artist-logo-preview-empty", "No preview"));
    });
}

async function handleLandingLogoFile(fileInput: HTMLInputElement, preview: HTMLElement): Promise<void> {
  if (blockDuringPropagation()) return;
  const file = fileInput.files?.[0];
  fileInput.value = "";
  if (!file || landingBusy || landingLogoBusy) return;
  if (artistBusy || artistDeleting || artistLogoBusy) {
    setStatus("Wait for the current artist request to finish before choosing a logo.", "info");
    return;
  }

  const allowed = ["image/png", "image/jpeg", "image/svg+xml"];
  if (!allowed.includes(file.type) && !/\.(png|jpe?g|svg)$/i.test(file.name)) {
    setStatus("Artist logo must be a PNG, JPEG, or SVG image.", "error");
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    setStatus("Artist logo must be 5 MiB or smaller.", "error");
    return;
  }
  if (!ensureBackend()) return;

  landingLogoBusy = true;
  syncLandingCreateLogoControls();
  setStatus(`Importing artist logo “${file.name}”…`);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const storedName = await api.importLogo(bytes, file.name);
    if (landingLogoFile) landingTransientLogos.add(landingLogoFile);
    landingLogoFile = storedName;
    refreshLandingLogoPreview(preview);
    setStatus("Artist logo imported.", "success");
  } catch (error) {
    setStatus(`Could not import artist logo: ${describeError(error)}`, "error");
  } finally {
    landingLogoBusy = false;
    syncLandingCreateLogoControls();
  }
}

/**
 * Clears the staged create-form logo. The imported draft file is unreferenced,
 * so it is deleted immediately and dropped from the transient cleanup set; the
 * form returns to "No logo" without needing a rebuild.
 */
function handleLandingLogoRemove(): void {
  if (blockDuringPropagation()) return;
  if (landingBusy || landingLogoBusy) return;
  const fileName = landingLogoFile;
  if (!fileName) return;

  const removeButton = document.getElementById("landing-logo-remove");
  const hadFocus = document.activeElement === removeButton;
  landingLogoFile = null;
  landingTransientLogos.delete(fileName);
  void api.removeLogo(fileName).catch(() => undefined);
  const preview = landingCard.querySelector<HTMLElement>(".landing-logo-preview");
  if (preview) refreshLandingLogoPreview(preview);
  syncLandingCreateLogoControls();
  if (hadFocus) document.getElementById("landing-logo-file")?.focus();
  setStatus("Artist logo removed.");
}

async function handleLandingCreate(
  nameInput: HTMLInputElement,
  submit: HTMLButtonElement,
): Promise<void> {
  if (enteringScope) return;
  if (blockDuringPropagation()) return;
  if (landingBusy) return;
  if (landingLogoBusy) {
    setStatus("Wait for the artist logo import to finish before creating.", "info");
    return;
  }
  if (artistBusy || artistDeleting || artistLogoBusy) {
    setStatus("Wait for the current artist request to finish before creating.", "info");
    return;
  }
  if (!ensureBackend()) return;

  const name = nameInput.value.trim();
  if (!name) {
    markFieldInvalid(nameInput, true);
    setStatus("Artist name is required.", "error");
    nameInput.focus();
    return;
  }
  markFieldInvalid(nameInput, false);

  landingBusy = true;
  submit.disabled = true;
  syncLandingManagementButtons();
  syncLandingCreateLogoControls();
  setStatus(`Creating artist “${name}”…`);

  try {
    const saved = await api.saveArtist({
      id: newId(),
      name,
      logo: {
        file_name: landingLogoFile,
        // Feature 29: artist geometry is render-dead; new artists keep the
        // defaults and every setlist sizes the shared image independently.
        width_mm: DEFAULT_LOGO_WIDTH_MM,
        alignment: "Center",
      },
    });
    // Feature 30 addition: a brand-new artist has no setlists, so this path
    // never opens the follow-vs-pin dialog. `Added artist` stays the status.
    artists.push(saved);
    artists.sort((left, right) => left.name.localeCompare(right.name));
    // The staged logo is now referenced by the record; stop tracking it so the
    // scope entry below does not try to clean it up.
    if (saved.logo.file_name) landingTransientLogos.delete(saved.logo.file_name);
    landingLogoFile = null;
    // The created name is committed: a later New-artist form starts blank.
    landingCreateNameDraft = "";
    // Warm the new artist's thumbnail so the landing row can paint it
    // immediately; `enterScope` then loads the setlist preview from storage.
    await warmArtistThumbUrl(saved.logo.file_name);
    setStatus(`Added artist “${saved.name}”.`, "success");
    await enterScope(saved.id);
  } catch (error) {
    setStatus(`Could not create artist: ${describeError(error)}`, "error");
  } finally {
    landingBusy = false;
    submit.disabled = false;
    syncLandingManagementButtons();
    syncLandingCreateLogoControls();
  }
}

/**
 * Once per scope entry, offers to assign every truly unfiled record (a null
 * `artist_id` with no resolved artist — dangling ids are excluded) to the
 * artist just entered. Confirming writes through the normal save commands
 * with per-record status; declining keeps them Unfiled.
 */
async function maybeOfferUnfiledAssignment(scope: Artist): Promise<void> {
  const offerSongs = songs.filter(
    (song) =>
      normalizeArtistId(song.artist_id) === null &&
      resolveArtistForSong(song, artists) === null,
  );
  const offerSetlists = setlists.filter(
    (setlist) => normalizeArtistId(setlist.artist_id) === null,
  );
  if (offerSongs.length === 0 && offerSetlists.length === 0) return;

  const signature = [
    ...offerSongs.map((song) => song.id),
    ...offerSetlists.map((setlist) => setlist.id),
  ]
    .sort()
    .join("|");
  if (landingOffered.get(scope.id) === signature) return;
  landingOffered.set(scope.id, signature);

  const confirmed = await showConfirmDialog({
    heading: "Assign unfiled records?",
    message: `${countLabel(offerSongs.length, "song")} and ${countLabel(offerSetlists.length, "setlist")} have no artist. Assign them to “${artistLabel(scope)}”?`,
    confirmLabel: "Assign",
    restoreFocus: () => setlistArtistFilterSelect.focus(),
  });
  if (!confirmed) return;

  let assignedSongs = 0;
  let assignedSetlists = 0;
  const failures: string[] = [];
  for (const song of offerSongs) {
    try {
      const saved = await api.saveSong({
        ...song,
        artist_id: scope.id,
        artist: scope.name.trim(),
      });
      const index = songs.findIndex((entry) => entry.id === saved.id);
      if (index >= 0) songs[index] = saved;
      assignedSongs += 1;
    } catch (error) {
      failures.push(`song “${song.title}” (${describeError(error)})`);
    }
  }
  for (const setlist of offerSetlists) {
    try {
      const saved = await api.saveSetlist({ ...setlist, artist_id: scope.id });
      const index = setlists.findIndex((entry) => entry.id === saved.id);
      if (index >= 0) {
        setlists[index] = {
          ...saved,
          artist_id: normalizeArtistId(saved.artist_id),
          target_runtime_secs: normalizeTargetRuntimeSecs(saved.target_runtime_secs),
        };
      }
      if (current?.id === saved.id) current = cloneSetlist(saved);
      assignedSetlists += 1;
    } catch (error) {
      failures.push(`setlist “${setlist.title}” (${describeError(error)})`);
    }
  }
  sortSetlists();
  renderAll();

  const summary = `Assigned ${countLabel(assignedSongs, "song")} and ${countLabel(assignedSetlists, "setlist")} to “${artistLabel(scope)}”.`;
  if (failures.length > 0) {
    setStatus(
      `${summary} Some records could not be assigned: ${summarizeRecords(failures)}.`,
      "error",
    );
  } else {
    setStatus(summary, "success");
  }
}

// ---------------------------------------------------------------------------
// Logo
// ---------------------------------------------------------------------------

async function handleLogoFile(): Promise<void> {
  const file = logoFileInput.files?.[0];
  logoFileInput.value = "";
  if (!file || !current) return;
  if (setlistLogoBusy) {
    setStatus("Wait for the logo import to finish.", "info");
    return;
  }
  if (captureGuard()) {
    renderLogoControls();
    return;
  }

  const allowed = ["image/png", "image/jpeg", "image/svg+xml"];
  if (!allowed.includes(file.type) && !/\.(png|jpe?g|svg)$/i.test(file.name)) {
    setStatus("Logo must be a PNG, JPEG, or SVG image.", "error");
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    setStatus("Logo must be 5 MiB or smaller.", "error");
    return;
  }

  // Hold Remove/Reset from the first await: a Reset during the file read must
  // not be undone by the import that follows.
  const setlist = current;
  setlistLogoBusy = true;
  renderLogoControls();
  try {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      setStatus(`Could not read logo: ${describeError(error)}`, "error");
      return;
    }
    if (current !== setlist) return;

    const previewUrl = URL.createObjectURL(file);
    const previousFileName = setlist.logo.file_name;
    setLogoPreview(previewUrl);
    renderLogoControls();
    markDirty();

    if (!backendAvailable) {
      setStatus("Logo preview is local only — the backend is unavailable.", "error");
      return;
    }

    try {
      const storedName = await api.importLogo(bytes, file.name);
      if (current !== setlist) {
        URL.revokeObjectURL(previewUrl);
        // The setlist moved on while the import was in flight; the new file is
        // unreferenced, so clean it up best-effort.
        void api.removeLogo(storedName).catch(() => undefined);
        return;
      }
      if (previousFileName && previousFileName !== storedName) {
        pendingLogoRemovals.add(previousFileName);
      }
      setlist.logo.file_name = storedName;
      renderLogoControls();
      markDirty();
      renderSheet();
      setStatus("Logo imported.", "success");
    } catch (error) {
      setStatus(`Could not import logo: ${describeError(error)}`, "error");
      // Keep the previous logo (if any) visible after a failed replacement.
      await loadLogoForCurrent();
      renderLogoControls();
    }
  } finally {
    setlistLogoBusy = false;
    renderLogoControls();
  }
}

async function handleLogoRemove(): Promise<void> {
  if (!current) return;
  if (setlistLogoBusy) {
    setStatus("Wait for the logo import to finish.", "info");
    return;
  }
  if (blockDuringPropagation()) return;
  if (captureGuard()) {
    renderLogoControls();
    return;
  }

  const fileName = current.logo.file_name;
  if (!fileName && !logoPreviewIsLocal) return;

  if (fileName) {
    // Defer the delete until Save succeeds. Discarding the edit must leave the
    // saved setlist's logo file intact.
    pendingLogoRemovals.add(fileName);
  }

  current.logo.file_name = null;
  // Keep the displayed image while the artist fallback (if any) loads. A local
  // upload preview stops winning so `refreshLogoIfChanged` can swap in the
  // stored fallback; with no fallback it clears normally.
  if (logoPreviewIsLocal) {
    logoPreviewIsLocal = false;
    loadedLogoFileName = null;
  }
  renderLogoControls();
  markDirty();
  // With no own logo the preview may now fall back to the artist's logo at the
  // setlist's own width/alignment (Feature 29); the per-setlist size survives.
  const owner = current;
  await refreshLogoIfChanged();
  if (current !== owner) return;
  // Remove disables itself once there is no own logo; leaving focus on the
  // disabled button would drop it to <body>. Move it to the upload control
  // unless the user deliberately focused something else during the read.
  if (isPageFocusLost() || document.activeElement === logoRemoveButton) {
    logoFileInput.focus();
  }
  setStatus(fileName ? "Logo removed — save to apply." : "Logo removed.");
}

/**
 * Feature 30: drops the setlist's own logo file so the live artist image
 * resolves again. Width/alignment stay untouched. A successful Reset disables
 * itself (there is no own file left), so focus moves to the upload control like
 * Remove. The abandoned own file joins `pendingLogoRemovals` so the normal save
 * cleanup removes it when unreferenced; `remove_logo` still skips shared files.
 */
async function handleLogoReset(): Promise<void> {
  if (!current) return;
  if (setlistLogoBusy) {
    setStatus("Wait for the logo import to finish.", "info");
    return;
  }
  if (blockDuringPropagation()) return;
  if (captureGuard()) {
    renderLogoControls();
    return;
  }

  const artist = findArtistById(artists, normalizeArtistId(current.artist_id));
  const ownFileName = current.logo.file_name;
  if (
    !ownFileName ||
    !artist?.logo.file_name ||
    ownFileName === artist.logo.file_name
  ) {
    renderLogoControls();
    return;
  }

  pendingLogoRemovals.add(ownFileName);
  current.logo.file_name = null;
  // Stop a local upload preview from winning so the resolved artist image can
  // actually swap in (same handoff as Remove).
  logoPreviewIsLocal = false;
  loadedLogoFileName = null;

  markDirty();
  renderLogoControls();
  renderSheet();
  // Sequence the resolved image before announcing the draft change.
  await refreshLogoIfChanged();
  logoFileInput.focus();
  setStatus("Artist logo restored — save to apply.");
}

async function cleanupPendingLogoRemovals(): Promise<void> {
  if (pendingLogoRemovals.size === 0 || !backendAvailable) return;

  const names = [...pendingLogoRemovals];
  pendingLogoRemovals.clear();

  for (const name of names) {
    // A retained old image may still be needed by a Feature 30 Edit retry.
    if (isPendingArtistLogoFile(name)) continue;
    if (setlists.some((setlist) => setlist.logo.file_name === name)) continue;
    // A leftover file is harmless; never fail a successful save over cleanup.
    await api.removeLogo(name).catch(() => undefined);
  }
}

/** The logo file actually shown (own → artist → none) with setlist geometry. */
function resolvedSetlistLogo(): LogoConfig | null {
  return current ? resolveSetlistLogo(current, artists) : null;
}

async function loadLogoForCurrent(): Promise<void> {
  // Clearing also invalidates any in-flight stored-logo request.
  clearLogoPreview();
  const request = logoRequestId;
  renderLogoControls();
  renderSheet();

  const fileName = resolvedSetlistLogo()?.file_name ?? null;
  if (!fileName || !backendAvailable) return;

  try {
    const url = await storedLogoUrl(fileName);
    if (request !== logoRequestId) {
      URL.revokeObjectURL(url);
      return;
    }
    logoSrc = url;
    logoPreviewIsLocal = false;
    loadedLogoFileName = fileName;
    logoPreviewError = null;
  } catch (error) {
    if (request === logoRequestId) {
      logoPreviewError = `Could not load logo: ${describeError(error)}`;
      setStatus(logoPreviewError, "error");
    }
  }
  renderSheet();
}

/**
 * Reloads the preview only when the resolved stored file changed, so artist
 * renames and unrelated renders do not revoke a working blob URL. A local
 * upload preview always wins until it is saved or cleared.
 *
 * A changed file is read **before** the displayed blob URL is revoked: removing
 * an own logo or swapping the artist image keeps the old image visible while the
 * replacement loads, so the preview never flashes the placeholder. A request
 * that loses to a newer preview or a different setlist is revoked unassigned.
 */
async function refreshLogoIfChanged(): Promise<void> {
  // Cancel any older resolution read first: if the resolved file flips back to
  // the already-loaded one, a stale in-flight read must not land afterwards.
  logoRequestId += 1;
  const request = logoRequestId;
  if (logoPreviewIsLocal) {
    logoPreviewError = null;
    return;
  }
  const fileName = resolvedSetlistLogo()?.file_name ?? null;

  // Check the empty resolution before the equality shortcut: Remove can clear
  // `logoPreviewIsLocal` while a local upload blob is still the displayed
  // `logoSrc`, and `null === loadedLogoFileName` would otherwise keep it.
  if (!fileName || !backendAvailable) {
    logoPreviewError = null;
    if (logoSrc) {
      clearLogoPreview();
      renderLogoControls();
      renderSheet();
    }
    return;
  }
  if (fileName === loadedLogoFileName) {
    logoPreviewError = null;
    return;
  }

  let url: string | null = null;
  try {
    url = await storedLogoUrl(fileName);
    if (request !== logoRequestId || logoPreviewIsLocal) {
      URL.revokeObjectURL(url);
      return;
    }
    const previous = logoSrc;
    logoSrc = url;
    url = null;
    logoPreviewIsLocal = false;
    loadedLogoFileName = fileName;
    logoPreviewError = null;
    if (previous) URL.revokeObjectURL(previous);
  } catch (error) {
    if (request !== logoRequestId) return;
    // The old image no longer matches the resolved file: clear truthfully and
    // remember the failure for the caller's terminal status.
    clearLogoPreview();
    renderLogoControls();
    renderSheet();
    logoPreviewError = `Could not load logo: ${describeError(error)}`;
    return;
  }

  renderLogoControls();
  renderSheet();
}

function setLogoPreview(url: string | null): void {
  // A local upload preview must win over any stored-logo load still in flight.
  clearLogoPreview();
  logoSrc = url;
  logoPreviewIsLocal = url !== null;
  renderSheet();
}

function clearLogoPreview(): void {
  // Invalidate pending loads so they cannot overwrite a newer preview or a
  // different setlist's logo after this clear.
  logoRequestId += 1;
  if (logoSrc) {
    URL.revokeObjectURL(logoSrc);
    logoSrc = null;
  }
  logoPreviewIsLocal = false;
  loadedLogoFileName = null;
  logoPreviewError = null;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Monotonic status generation; stale deferred announcements must not win. */
let statusSeq = 0;

function markDirty(): void {
  const wasDirty = dirty;
  dirty = true;
  const persisted = current ? setlists.some((setlist) => setlist.id === current?.id) : false;
  dirtyIndicator.hidden = false;
  dirtyIndicator.textContent = persisted ? "Unsaved changes" : "Not saved yet";
  if (wasDirty) return;
  // Announce only the clean-to-dirty transition (renderMeta rewrites the same
  // label on every render, which must stay silent). Unhiding a badge whose
  // text is unchanged need not announce, so clear-then-set in a later task;
  // the label is re-read then in case it flipped in between.
  window.setTimeout(() => {
    if (!dirty || dirtyIndicator.hidden) return;
    const label = dirtyIndicator.textContent;
    if (!label) return;
    dirtyIndicator.textContent = "";
    window.setTimeout(() => {
      if (!dirty || dirtyIndicator.hidden) return;
      dirtyIndicator.textContent = label;
    }, 0);
  }, 0);
}

function setStatus(
  message: string,
  kind: StatusKind = "info",
  timeoutMs = 5000,
): void {
  // A logo preview failure stays visible on top of later non-error outcomes
  // until a successful logo load clears it.
  if (logoPreviewError && kind !== "error") {
    message = `${message} ${logoPreviewError}`;
    kind = "error";
  }
  statusSeq += 1;
  const seq = statusSeq;
  const isError = kind === "error";
  statusEl.dataset.kind = kind;
  // Errors mirror into the always-present assertive region; the visible copy
  // is hidden from AT while it is an error so it is not announced twice.
  // Info/success/warning stay on the polite visible region.
  if (isError) {
    statusEl.setAttribute("aria-hidden", "true");
  } else {
    statusEl.removeAttribute("aria-hidden");
  }

  if (statusTimer !== undefined) {
    window.clearTimeout(statusTimer);
    statusTimer = undefined;
  }

  // Clear-then-set in a later task so an identical repeated message is a
  // fresh mutation screen readers re-announce (#45).
  statusEl.textContent = "";
  statusAlertEl.textContent = "";
  window.setTimeout(() => {
    if (seq !== statusSeq) return;
    statusEl.textContent = message;
    if (isError) statusAlertEl.textContent = message;
  }, 0);

  // "warning" persists like "error": a duplicate-title warning must not
  // expire silently while it is the only copy (#31).
  if (kind !== "error" && kind !== "warning") {
    statusTimer = window.setTimeout(() => {
      if (seq !== statusSeq) return;
      statusEl.textContent = "";
      statusAlertEl.textContent = "";
      statusTimer = undefined;
    }, timeoutMs);
  }
}

function ensureBackend(): boolean {
  if (backendAvailable) return true;
  setStatus("Local backend unavailable — start the desktop app with `npm run tauri dev`.", "error");
  return false;
}

function describeError(error: unknown): string {
  let message: string;
  if (typeof error === "string") {
    message = error;
  } else if (error instanceof Error) {
    message = error.message;
  } else {
    try {
      message = JSON.stringify(error) ?? String(error);
    } catch {
      message = String(error);
    }
  }

  // `AppError::InvalidInput` serializes as "invalid input: ...". The prefix is
  // backend jargon; the payload is already written for the status line.
  return message.replace(/^invalid input:\s*/i, "");
}

/** UUID v4 with a fallback for webviews without `crypto.randomUUID`. */
function newId(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function trimmedOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function markFieldInvalid(input: HTMLInputElement, invalid: boolean): void {
  input.classList.toggle("is-invalid", invalid);
  if (invalid) {
    input.setAttribute("aria-invalid", "true");
  } else {
    input.removeAttribute("aria-invalid");
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function isLogoAlignment(value: string): value is LogoAlignment {
  return value === "Left" || value === "Center" || value === "Right";
}

function isPageMode(value: string): value is PageMode {
  return value === "Single" || value === "Multiple";
}

function isSongSortKey(value: string): value is SongSortKey {
  return value === "title" || value === "artist" || value === "key" || value === "tuning";
}

interface FieldHandle {
  element: HTMLLabelElement;
  input: HTMLInputElement;
}

function textField(label: string, value: string, placeholder?: string): FieldHandle {
  const input = document.createElement("input");
  input.type = "text";
  input.value = value;
  if (placeholder) input.placeholder = placeholder;
  return labeledField(label, input);
}

function numberField(
  label: string,
  value: number | null,
  min: number,
  max: number,
): FieldHandle {
  const input = document.createElement("input");
  input.type = "number";
  input.min = String(min);
  input.max = String(max);
  input.inputMode = "numeric";
  input.value = value === null ? "" : String(value);
  return labeledField(label, input);
}

function labeledField(label: string, input: HTMLInputElement): FieldHandle {
  const element = el("label", "item-field");
  element.append(el("span", "item-field-label", label), input);
  return { element, input };
}

void init();
