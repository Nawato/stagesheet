/**
 * Device-local persistence for the Feature 30 Keep/Follow logo retries.
 *
 * This is UI state, not user data: it lives in `localStorage` (the Feature 29
 * guard precedent, SKILL.md hard rule 4), never enters the backup envelope,
 * and the backend never reads it. It holds one record per artist with a
 * pending retry, mirroring the in-memory map in `main.ts`. All storage access
 * is best-effort: missing, corrupt, or throwing storage reads as no records.
 */

export interface PendingArtistLogoPin {
  artistId: string;
  oldFileName: string;
  targetIds: string[];
}

export const PENDING_LOGO_PIN_KEY = "stagesheet.pendingLogoPin";

/** Same plain-name rule as `src/logo.ts`: no paths, no traversal. */
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The slice of `Storage` this module needs; tests pass a fake. */
export interface PendingLogoPinStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): PendingLogoPinStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Validates one stored record; returns null for anything malformed. */
function validatePendingLogoPin(value: unknown): PendingArtistLogoPin | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const { artistId, oldFileName, targetIds } = value as Record<string, unknown>;
  if (!isNonEmptyString(artistId)) return null;
  if (
    !isNonEmptyString(oldFileName) ||
    !SAFE_FILE_NAME.test(oldFileName) ||
    oldFileName.includes("..")
  ) {
    return null;
  }
  if (!Array.isArray(targetIds) || targetIds.length === 0) return null;
  const ids: string[] = [];
  for (const id of targetIds) {
    if (!isNonEmptyString(id)) return null;
    ids.push(id);
  }
  return { artistId, oldFileName, targetIds: ids };
}

/** Dedupes by artistId, last record wins (Map set order, latest value). */
function dedupePendingLogoPins(
  records: readonly PendingArtistLogoPin[],
): PendingArtistLogoPin[] {
  const byArtist = new Map<string, PendingArtistLogoPin>();
  for (const record of records) byArtist.set(record.artistId, record);
  return [...byArtist.values()];
}

/**
 * Parses the stored array. Invalid entries drop individually; corrupt or
 * non-array JSON is wholly invalid (null) so the caller can clear it.
 */
function parsePendingLogoPins(raw: string): PendingArtistLogoPin[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const records: PendingArtistLogoPin[] = [];
  for (const entry of parsed) {
    const record = validatePendingLogoPin(entry);
    if (record) records.push(record);
  }
  return dedupePendingLogoPins(records);
}

/** Reads the stored records; a wholly corrupt entry is cleared and reads empty. */
export function readPendingLogoPins(
  storage?: PendingLogoPinStorage,
): PendingArtistLogoPin[] {
  const store = storage ?? defaultStorage();
  if (!store) return [];

  let raw: string | null;
  try {
    raw = store.getItem(PENDING_LOGO_PIN_KEY);
  } catch {
    return [];
  }
  if (raw === null) return [];
  const records = parsePendingLogoPins(raw);
  if (records === null) {
    clearPendingLogoPin(store);
    return [];
  }
  return records;
}

/** Persists the records; storage failures keep the in-memory retries only. */
export function writePendingLogoPins(
  records: readonly PendingArtistLogoPin[],
  storage?: PendingLogoPinStorage,
): void {
  const store = storage ?? defaultStorage();
  if (!store) return;
  try {
    store.setItem(PENDING_LOGO_PIN_KEY, JSON.stringify(dedupePendingLogoPins(records)));
  } catch {
    // Best-effort: the caller still holds the records in memory.
  }
}

/** Drops all stored records; storage failures are ignored. */
export function clearPendingLogoPin(storage?: PendingLogoPinStorage): void {
  const store = storage ?? defaultStorage();
  if (!store) return;
  try {
    store.removeItem(PENDING_LOGO_PIN_KEY);
  } catch {
    // Best-effort: a stale entry is re-validated (and dropped) on next read.
  }
}
