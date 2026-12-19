/**
 * One-file backup and restore for the whole library.
 *
 * The backup is a versioned JSON envelope:
 *
 * ```json
 * {
 *   "schema_version": 2, "exported_at": "…",
 *   "artists": [], "songs": [], "setlists": [], "logos": {}
 * }
 * ```
 *
 * Restore is deliberately frontend-only: it reuses `list_artists`/`list_songs`/
 * `list_setlists` to build the envelope and `save_artist`/`save_song`/
 * `save_setlist` to write records back, so the existing Rust validation and
 * serde migrations stay the single authority. Files are read/written through the
 * dialog-scoped `fs` permission (opening or saving a path extends the
 * `$APPDATA/stagesheet/**` scope to that one file); no new commands and no
 * capability widening.
 *
 * Schema 2 embeds referenced logo bytes as base64 under `logos` (plain stored
 * file name -> bytes), deduped across artists and setlists: at most 5 MiB per
 * file and 32 MiB decoded in total, in sorted file-name order. Missing,
 * unreadable, oversized, or excess files are omitted on export and reported.
 * On restore, embedded logos are imported through `import_logo` before any
 * record is saved and references are rewritten to the returned stored name;
 * failures keep the original `logo.file_name`. Schema 1 files carry no logos
 * and still restore (same-device files keep working, new-device logos are
 * re-imported manually).
 */

import { open, save } from "@tauri-apps/plugin-dialog";
import { readFile, writeFile } from "@tauri-apps/plugin-fs";
import { downloadDir, join } from "@tauri-apps/api/path";

import { bytesToBase64, isPlainLogoFileName, storedLogoBytes } from "./logo";
import {
  DEFAULT_LOGO_WIDTH_MM,
  normalizeArtistId,
  withBreakDefaults,
  withPageModeDefaults,
  withSheetDefaults,
} from "./types";
import type {
  Artist,
  BreakItem,
  LogoAlignment,
  LogoConfig,
  Setlist,
  SetlistItem,
  SheetOptions,
  Song,
} from "./types";

/**
 * Envelope version written by this build. Bump when the payload shape changes.
 * V2 adds the embedded `logos` map; earlier additive fields (artists array,
 * tuning, capo, sheet options, page mode, target runtime, break seconds)
 * stayed schema 1 because the per-record normalizers absorb them.
 */
export const BACKUP_SCHEMA_VERSION = 2;
/** Per-file embedded-logo cap, mirroring the backend `import_logo` limit. */
export const BACKUP_MAX_LOGO_BYTES = 5 * 1024 * 1024;
/** Total decoded embedded-logo cap for one backup envelope. */
export const BACKUP_MAX_TOTAL_LOGO_BYTES = 32 * 1024 * 1024;

export interface BackupEnvelope {
  schema_version: number;
  exported_at: string;
  artists: Artist[];
  songs: Song[];
  setlists: Setlist[];
  /** Plain stored logo file name -> base64 bytes. Empty for schema 1 files. */
  logos: Record<string, string>;
}

export interface BackupRecords {
  artists: Artist[];
  songs: Song[];
  setlists: Setlist[];
}

export interface ParsedBackup {
  envelope: BackupEnvelope;
  /** Human-readable reasons for records dropped during structural validation. */
  skipped: string[];
  /** Human-readable reasons for embedded logos dropped during validation. */
  skippedLogos: string[];
}

export type BackupExportOutcome =
  | { status: "canceled" }
  | {
      status: "exported";
      path: string;
      artists: number;
      songs: number;
      setlists: number;
      logos: number;
      /** Referenced logos omitted from the envelope, with reasons. */
      skippedLogos: string[];
    };

export type BackupReadOutcome =
  | { status: "canceled" }
  | { status: "loaded"; path: string; backup: ParsedBackup };

export type PreparedBackupOutcome =
  | { status: "canceled" }
  | { status: "saved"; path: string };

/** Builds the envelope that is written to disk. */
export function createBackupEnvelope(
  records: BackupRecords,
  logos: Record<string, string> = {},
  now: Date = new Date(),
): BackupEnvelope {
  return {
    schema_version: BACKUP_SCHEMA_VERSION,
    exported_at: now.toISOString(),
    artists: records.artists,
    songs: records.songs,
    setlists: records.setlists,
    logos,
  };
}

/** Referenced logo file names across artists and setlists, deduped and sorted. */
export function referencedLogoFileNames(
  records: Pick<BackupRecords, "artists" | "setlists">,
): string[] {
  const names = new Set<string>();
  for (const artist of records.artists) {
    if (artist.logo.file_name) names.add(artist.logo.file_name);
  }
  for (const setlist of records.setlists) {
    if (setlist.logo.file_name) names.add(setlist.logo.file_name);
  }
  return [...names].sort();
}

/** Strictly decodes one embedded logo; throws on malformed base64. */
export function decodeBackupLogo(value: string): Uint8Array {
  if (decodedBase64Size(value) === null) {
    throw new Error("invalid base64");
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Reads referenced stored logos for embedding, in sorted file-name order.
 * Missing/unreadable files and files over the per-file or total decoded caps
 * are omitted and reported; the rest become the envelope `logos` map.
 */
export async function collectBackupLogos(
  records: BackupRecords,
): Promise<{ logos: Record<string, string>; skipped: string[] }> {
  const logos: Record<string, string> = {};
  const skipped: string[] = [];
  let totalBytes = 0;
  for (const fileName of referencedLogoFileNames(records)) {
    let bytes: Uint8Array;
    try {
      bytes = await storedLogoBytes(fileName);
    } catch (error) {
      skipped.push(`logo “${fileName}” (${describeError(error)})`);
      continue;
    }
    if (bytes.byteLength > BACKUP_MAX_LOGO_BYTES) {
      skipped.push(`logo “${fileName}” (exceeds the 5 MiB logo limit)`);
      continue;
    }
    if (totalBytes + bytes.byteLength > BACKUP_MAX_TOTAL_LOGO_BYTES) {
      skipped.push(`logo “${fileName}” (exceeds the 32 MiB backup logo limit)`);
      continue;
    }
    logos[fileName] = bytesToBase64(bytes);
    totalBytes += bytes.byteLength;
  }
  return { logos, skipped };
}

/** Suggested backup file name for `now`; `beforeRestore` marks a safety snapshot. */
export function backupFileName(now: Date = new Date(), beforeRestore = false): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "-",
    pad(now.getHours()),
    pad(now.getMinutes()),
  ].join("");
  return `stagesheet-backup-${stamp}${beforeRestore ? "-before-restore" : ""}.json`;
}

/**
 * Prompts for a destination (dialog-scoped) and writes an already-built
 * envelope. Used for the pre-restore safety snapshot, where cancelling the
 * save must never block the restore that follows.
 */
export async function writePreparedBackup(
  envelope: BackupEnvelope,
  suggestedFileName?: string,
  title = "Save StageSheet backup",
): Promise<PreparedBackupOutcome> {
  const stamped = envelope.exported_at ? new Date(envelope.exported_at) : new Date();
  const fileName =
    suggestedFileName ??
    backupFileName(Number.isNaN(stamped.getTime()) ? new Date() : stamped);
  const path = await save({
    title,
    defaultPath: await defaultBackupPath(fileName),
    canCreateDirectories: true,
    filters: [{ name: "StageSheet backup", extensions: ["json"] }],
  });
  if (!path) return { status: "canceled" };

  await writeFile(path, new TextEncoder().encode(`${JSON.stringify(envelope, null, 2)}\n`));
  return { status: "saved", path };
}

/**
 * Prompts for a destination and writes the envelope. The caller is responsible
 * for loading current records and saving any dirty editor state first.
 */
export async function exportBackup(records: BackupRecords): Promise<BackupExportOutcome> {
  const now = new Date();
  const { logos, skipped } = await collectBackupLogos(records);
  const envelope = createBackupEnvelope(records, logos, now);
  const written = await writePreparedBackup(
    envelope,
    backupFileName(now),
    "Back up StageSheet library",
  );
  if (written.status === "canceled") return { status: "canceled" };

  return {
    status: "exported",
    path: written.path,
    artists: envelope.artists.length,
    songs: envelope.songs.length,
    setlists: envelope.setlists.length,
    logos: Object.keys(logos).length,
    skippedLogos: skipped,
  };
}

/**
 * Prompts for a backup file, reads it, and validates the envelope. Structural
 * problems throw with a user-facing message; individual malformed records are
 * collected in `skipped` so the caller can report them before restoring.
 */
export async function readBackupFile(): Promise<BackupReadOutcome> {
  const selected = await open({
    title: "Restore StageSheet backup",
    multiple: false,
    directory: false,
    filters: [{ name: "StageSheet backup", extensions: ["json"] }],
  });
  const path = Array.isArray(selected) ? selected[0] : selected;
  if (!path) return { status: "canceled" };

  const bytes = await readFile(path);
  const text = decodeUtf8(bytes);
  return { status: "loaded", path, backup: parseBackupEnvelope(text) };
}

/** Parses and structurally validates a backup envelope. Exported for reuse. */
export function parseBackupEnvelope(text: string): ParsedBackup {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Not a StageSheet backup: the file is not valid JSON.");
  }

  if (!isRecord(value)) {
    throw new Error("Not a StageSheet backup: expected a JSON object.");
  }

  const version = value.schema_version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new Error("Not a StageSheet backup: missing or invalid schema_version.");
  }
  if (version > BACKUP_SCHEMA_VERSION) {
    throw new Error(
      `This backup uses schema ${version}, but this StageSheet version supports up to ${BACKUP_SCHEMA_VERSION}. Update StageSheet to restore it.`,
    );
  }
  if (!Array.isArray(value.songs)) {
    throw new Error("Not a StageSheet backup: songs must be an array.");
  }
  if (!Array.isArray(value.setlists)) {
    throw new Error("Not a StageSheet backup: setlists must be an array.");
  }
  if (value.artists !== undefined && value.artists !== null && !Array.isArray(value.artists)) {
    throw new Error("Not a StageSheet backup: artists must be an array.");
  }
  if (
    version >= 2 &&
    value.logos !== undefined &&
    value.logos !== null &&
    !isRecord(value.logos)
  ) {
    throw new Error("Not a StageSheet backup: logos must be an object.");
  }

  // Migrations keyed by source version belong in migrateEnvelope, before the
  // per-record normalizers run.
  const migrated = migrateEnvelope(version, value);

  const skipped: string[] = [];
  const artists: Artist[] = [];
  migrated.artists.forEach((raw, index) => {
    try {
      artists.push(normalizeArtist(raw));
    } catch (error) {
      skipped.push(`artist ${index + 1} (${describeError(error)})`);
    }
  });

  const songs: Song[] = [];
  migrated.songs.forEach((raw, index) => {
    try {
      songs.push(normalizeSong(raw));
    } catch (error) {
      skipped.push(`song ${index + 1} (${describeError(error)})`);
    }
  });

  const setlists: Setlist[] = [];
  migrated.setlists.forEach((raw, index) => {
    try {
      setlists.push(normalizeSetlist(raw));
    } catch (error) {
      skipped.push(`setlist ${index + 1} (${describeError(error)})`);
    }
  });

  const { logos, skippedLogos } = validateBackupLogos(migrated.logos);

  return {
    envelope: {
      schema_version: version,
      exported_at: typeof value.exported_at === "string" ? value.exported_at : "",
      artists,
      songs,
      setlists,
      logos,
    },
    skipped,
    skippedLogos,
  };
}

// ---------------------------------------------------------------------------
// Envelope migration
// ---------------------------------------------------------------------------

interface MigratedRecords {
  artists: unknown[];
  songs: unknown[];
  setlists: unknown[];
  logos: unknown;
}

/**
 * Maps an older envelope to the current payload shape. Structural validation
 * already ran, so `version` is 1..=BACKUP_SCHEMA_VERSION.
 */
function migrateEnvelope(
  version: number,
  value: Record<string, unknown>,
): MigratedRecords {
  switch (version) {
    case 1:
      return {
        // Feature 14 added the top-level artists array without a version bump.
        // Backups from older builds have no key; treat that as an empty list.
        // Schema 1 predates embedded logos, so any stray key is dropped.
        artists: Array.isArray(value.artists) ? (value.artists as unknown[]) : [],
        songs: value.songs as unknown[],
        setlists: value.setlists as unknown[],
        logos: {},
      };
    case 2:
      return {
        artists: Array.isArray(value.artists) ? (value.artists as unknown[]) : [],
        songs: value.songs as unknown[],
        setlists: value.setlists as unknown[],
        logos: value.logos ?? {},
      };
    default:
      // Unreachable: versions outside 1..=BACKUP_SCHEMA_VERSION are rejected
      // before this runs. Kept explicit so a future bump cannot silently fall
      // through with an unmigrated payload.
      throw new Error(`Unsupported backup schema ${version}.`);
  }
}

/** Decoded byte length of a strict base64 string, or null when malformed. */
function decodedBase64Size(value: string): number | null {
  if (!value || value.length % 4 !== 0) return null;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const bodyEnd = value.length - padding;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const isAlphabet =
      (code >= 0x41 && code <= 0x5a) || // A-Z
      (code >= 0x61 && code <= 0x7a) || // a-z
      (code >= 0x30 && code <= 0x39) || // 0-9
      code === 0x2b || // +
      code === 0x2f; // /
    if (index < bodyEnd ? !isAlphabet : code !== 0x3d) return null; // =
  }
  return (value.length / 4) * 3 - padding;
}

/**
 * Keeps only plain-named, strictly base64, in-cap embedded logos, in sorted
 * file-name order. Dropped entries are reported with their reason; records
 * referencing them keep their original `logo.file_name` on restore.
 */
function validateBackupLogos(value: unknown): {
  logos: Record<string, string>;
  skippedLogos: string[];
} {
  const logos: Record<string, string> = {};
  const skippedLogos: string[] = [];
  if (!isRecord(value)) return { logos, skippedLogos };

  let totalBytes = 0;
  for (const fileName of Object.keys(value).sort()) {
    const entry = value[fileName];
    if (!isPlainLogoFileName(fileName)) {
      skippedLogos.push(`logo “${fileName}” (invalid file name)`);
      continue;
    }
    if (typeof entry !== "string") {
      skippedLogos.push(`logo “${fileName}” (invalid base64)`);
      continue;
    }
    const size = decodedBase64Size(entry);
    if (size === null) {
      skippedLogos.push(`logo “${fileName}” (invalid base64)`);
      continue;
    }
    if (size > BACKUP_MAX_LOGO_BYTES) {
      skippedLogos.push(`logo “${fileName}” (exceeds the 5 MiB logo limit)`);
      continue;
    }
    if (totalBytes + size > BACKUP_MAX_TOTAL_LOGO_BYTES) {
      skippedLogos.push(`logo “${fileName}” (exceeds the 32 MiB backup logo limit)`);
      continue;
    }
    logos[fileName] = entry;
    totalBytes += size;
  }
  return { logos, skippedLogos };
}

// ---------------------------------------------------------------------------
// Record normalization (serde-compatible defaults)
// ---------------------------------------------------------------------------

function normalizeArtist(value: unknown): Artist {
  if (!isRecord(value)) throw new Error("artist must be an object");

  // Rust trims the name in both directions; mirror that on restore so an older
  // backup with padding restores without surrounding whitespace.
  const name = requireString(value.name, "name").trim();
  const rawLogo = value.logo ?? {};
  if (!isRecord(rawLogo)) throw new Error("artist logo must be an object");

  return {
    id: requireString(value.id, "id"),
    name,
    logo: normalizeLogo(rawLogo),
  };
}

function normalizeSong(value: unknown): Song {
  if (!isRecord(value)) throw new Error("song must be an object");

  return {
    id: requireString(value.id, "id"),
    title: requireString(value.title, "title"),
    artist: optionalText(value.artist),
    artist_id: optionalArtistId(value.artist_id),
    bpm: optionalInteger(value.bpm, 0xffff, "bpm"),
    key: optionalText(value.key),
    tuning: optionalText(value.tuning),
    capo: optionalText(value.capo),
    duration_secs: optionalInteger(value.duration_secs, 0xffffffff, "duration_secs"),
    notes: optionalText(value.notes),
  };
}

function normalizeSetlist(value: unknown): Setlist {
  if (!isRecord(value)) throw new Error("setlist must be an object");

  const rawItems = value.items ?? [];
  if (!Array.isArray(rawItems)) throw new Error("items must be an array");
  const items = rawItems.map((raw, index) => {
    try {
      return normalizeItem(raw);
    } catch (error) {
      throw new Error(`item ${index + 1}: ${describeError(error)}`);
    }
  });

  // The first schema draft used `logo_config`; accept it like the Rust alias.
  const rawLogo = value.logo ?? value.logo_config ?? {};
  if (!isRecord(rawLogo)) throw new Error("logo must be an object");

  return {
    id: requireString(value.id, "id"),
    title: requireString(value.title, "title"),
    venue: optionalText(value.venue),
    date: optionalText(value.date),
    items,
    logo: normalizeLogo(rawLogo),
    sheet_options: normalizeSheetOptions(value.sheet_options),
    page_mode: withPageModeDefaults(
      typeof value.page_mode === "string" ? value.page_mode : null,
    ),
    // Additive like page_mode: missing in older backups restores as null
    // (no target), and the u32 ceiling keeps oversized legacy values loading
    // so Rust validation reports them on save instead of dropping them here.
    target_runtime_secs: optionalInteger(
      value.target_runtime_secs,
      0xffffffff,
      "target_runtime_secs",
    ),
    artist_id: optionalArtistId(value.artist_id),
    // Rust defaults missing timestamps to now; mirror that here so the typed
    // payload always carries strings.
    created_at: optionalTimestamp(value.created_at),
    updated_at: optionalTimestamp(value.updated_at),
  };
}

function normalizeItem(value: unknown): SetlistItem {
  if (!isRecord(value)) throw new Error("must be an object");

  const hasSong = value.Song !== undefined;
  const hasBreak = value.Break !== undefined;
  if (hasSong && hasBreak) throw new Error("cannot be both a song and a break");
  if (hasSong) return { Song: normalizeSong(value.Song) };
  if (hasBreak) return { Break: normalizeBreak(value.Break) };
  throw new Error("missing Song or Break payload");
}

function normalizeBreak(value: unknown): BreakItem {
  if (!isRecord(value)) throw new Error("break must be an object");

  // Schema-1 backups written by older builds carry legacy `duration_mins`;
  // current builds write `duration_secs`. The shared normalizer prefers seconds
  // and converts minutes × 60, exactly like the Rust serde migration.
  const durationSecs = optionalInteger(value.duration_secs, 0xffffffff, "duration_secs");
  const durationMins = optionalInteger(value.duration_mins, 0xffffffff, "duration_mins");
  if (durationSecs === null && durationMins === null) {
    throw new Error("missing break duration");
  }

  return withBreakDefaults({
    duration_secs: durationSecs,
    duration_mins: durationMins,
    note: optionalText(value.note),
    label: optionalText(value.label),
  });
}

function normalizeLogo(value: Record<string, unknown>): LogoConfig {
  const width = value.width_mm;
  if (
    width !== undefined &&
    width !== null &&
    (typeof width !== "number" || !Number.isFinite(width))
  ) {
    throw new Error("invalid logo width_mm");
  }

  return {
    file_name: optionalText(value.file_name),
    width_mm: typeof width === "number" ? width : DEFAULT_LOGO_WIDTH_MM,
    alignment: normalizeAlignment(value.alignment),
  };
}

function normalizeAlignment(value: unknown): LogoAlignment {
  if (value === undefined || value === null) return "Center";
  if (typeof value !== "string") throw new Error("invalid logo alignment");

  switch (value.trim().toLowerCase()) {
    case "left":
      return "Left";
    case "center":
    case "centre":
      return "Center";
    case "right":
      return "Right";
    default:
      throw new Error(`unknown logo alignment \`${value}\``);
  }
}

function normalizeSheetOptions(value: unknown): SheetOptions {
  if (value === undefined || value === null) return withSheetDefaults(null);
  if (!isRecord(value)) throw new Error("sheet_options must be an object");

  const read = (key: keyof SheetOptions): boolean => {
    const raw = value[key];
    if (raw === undefined || raw === null) return true;
    if (typeof raw !== "boolean") {
      throw new Error(`sheet_options.${key} must be a boolean`);
    }
    return raw;
  };

  return {
    show_key: read("show_key"),
    show_tuning: read("show_tuning"),
    show_tempo: read("show_tempo"),
    show_duration: read("show_duration"),
    show_comment: read("show_comment"),
  };
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`missing or empty ${field}`);
  }
  return value;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** Missing/null/blank artist record ids normalize to null; other types fail. */
function optionalArtistId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error("invalid artist_id");
  return normalizeArtistId(value);
}

function optionalInteger(value: unknown, max: number, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > max
  ) {
    throw new Error(`invalid ${field}`);
  }
  return value;
}

function optionalTimestamp(value: unknown): string {
  return typeof value === "string" && value.trim()
    ? value
    : new Date().toISOString();
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Not a StageSheet backup: the file is not UTF-8 text.");
  }
}

async function defaultBackupPath(fileName: string): Promise<string> {
  try {
    return await join(await downloadDir(), fileName);
  } catch {
    // The dialog still opens in a sensible folder with a bare file name.
    return fileName;
  }
}

function describeError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}
