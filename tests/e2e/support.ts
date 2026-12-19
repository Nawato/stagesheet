/**
 * E2E support: seed models and an in-memory Tauri IPC test double.
 *
 * `openApp()` installs `window.__TAURI_INTERNALS__.invoke` before the app
 * boots so browser specs can exercise frontend flows that need saved records.
 * This fake mirrors the camelCase `api.ts` command surface and basic save
 * validation for those flows only — it is NOT the data/storage authority.
 * Rust validation, serde defaults, persistence, logo decoding, and backup
 * dialogs stay covered by `cargo test` and manual desktop QA; unsupported
 * commands throw, logo import is deterministic (`imported-N.png`, bytes kept
 * in `logoFiles`) and removal mirrors the backend's referenced-file skip while
 * recording actual deletions, and only the error hooks needed for
 * rollback/warning tests are simulated. Export save dialogs/fs writes are
 * captured (`__STAGESHEET_FAKE__.exports()`) so export specs can inspect the
 * written bytes. Restore specs (#53) seed a backup file and cancel/fail the
 * dialog save through the same fake (`setBackupFile`/`setDialogSave*`).
 */

import { expect, type Page } from "@playwright/test";

import type { Artist, Setlist, Song } from "../../src/types";

export interface Seed {
  artists?: Artist[];
  songs?: Song[];
  setlists?: Setlist[];
  logoFiles?: Record<string, number[]>;
}

export function makeArtist(id: string, name: string, logoFileName: string | null = null): Artist {
  return {
    id,
    name,
    logo: {
      file_name: logoFileName,
      width_mm: 40,
      alignment: "Center",
    },
  };
}

export function makeSong(overrides: Partial<Song> & Pick<Song, "id" | "title">): Song {
  return {
    artist: null,
    artist_id: null,
    bpm: null,
    key: null,
    tuning: null,
    capo: null,
    duration_secs: null,
    notes: null,
    ...overrides,
  };
}

export function makeSetlist(
  overrides: Partial<Setlist> & Pick<Setlist, "id" | "title">,
): Setlist {
  const stamp = "2026-01-01T00:00:00.000Z";
  return {
    venue: null,
    date: null,
    items: [],
    logo: { file_name: null, width_mm: 40, alignment: "Center" },
    sheet_options: {
      show_key: true,
      show_tuning: true,
      show_tempo: true,
      show_duration: true,
      show_comment: true,
    },
    page_mode: "Single",
    target_runtime_secs: null,
    artist_id: null,
    created_at: stamp,
    updated_at: stamp,
    ...overrides,
  };
}

export function monthDate(monthOffset: number, day = 15): string {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth() + monthOffset, day);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}-${String(day).padStart(2, "0")}`;
}

/** Injects an in-memory fake Tauri IPC backend and opens the app. */
export async function openApp(page: Page, seed: Seed = {}): Promise<void> {
  await page.addInitScript((initial) => {
    const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
    const state = {
      artists: initial.artists ?? [],
      songs: initial.songs ?? [],
      setlists: initial.setlists ?? [],
      logoFiles: initial.logoFiles ?? {},
      exports: {} as Record<string, number[]>,
      vectorPdfCalls: [] as Array<{
        setlistId?: string;
        logoFileName?: string | null;
        hasLogoBytes?: boolean;
      }>,
      saveSetlistCalls: 0,
      failSaveSetlistAt: null as number | null,
      failDeleteSetlist: false,
      importCounter: 0,
      removedLogos: [] as string[],
      // Restore specs (#53): a readable backup file by basename + the path
      // the open dialog returns, and an optional cancelled/failed save.
      backupFiles: {} as Record<string, number[]>,
      backupOpenPath: null as string | null,
      dialogSaveCanceled: false,
      dialogSaveFails: false,
    };

    const missingArtist = (title: string) =>
      new Error(`\u201c${title}\u201d has no artist \u2014 assign it before saving.`);

    const trimmedLength = (value: unknown): number =>
      typeof value === "string" ? value.trim().length : 0;

    const validateSong = (song: Song & { title: string }) => {
      if (!String(song.title).trim()) throw new Error("song title must not be empty");
      if (trimmedLength(song.tuning) > 24) {
        throw new Error("song tuning must be at most 24 characters");
      }
      if (trimmedLength(song.capo) > 24) {
        throw new Error("song capo must be at most 24 characters");
      }
      if (trimmedLength(song.notes) > 140) {
        throw new Error("song comment must be at most 140 characters");
      }
    };

    const validateArtist = (artist: Artist) => {
      artist.name = String(artist.name ?? "").trim();
      if (!artist.name) throw new Error("artist name must not be empty");
      const width = Number(artist.logo?.width_mm);
      if (!Number.isFinite(width) || width < 10 || width > 80) {
        throw new Error("logo width must be between 10 and 80 mm");
      }
      const name = artist.logo?.file_name;
      if (
        name != null &&
        (typeof name !== "string" ||
          !name ||
          name === "." ||
          name === ".." ||
          /[\\/:\0]/.test(name))
      ) {
        throw new Error("logo file name must be a plain file name without path segments");
      }
    };

    const invoke = async (
      cmd: string,
      args: any = {},
      opts?: { headers?: Record<string, string> },
    ) => {
      switch (cmd) {
        case "list_artists":
          return clone(state.artists);
        case "list_songs":
          return clone(state.songs);
        case "list_setlists":
          return clone(state.setlists);
        case "save_artist": {
          const artist = clone(args.artist);
          validateArtist(artist);
          const index = state.artists.findIndex((entry) => entry.id === artist.id);
          if (index >= 0) state.artists[index] = artist;
          else state.artists.push(artist);
          return clone(artist);
        }
        case "delete_artist":
          state.artists = state.artists.filter((entry) => entry.id !== args.id);
          return null;
        case "save_song": {
          const song = clone(args.song);
          song.title = String(song.title).trim();
          validateSong(song);
          if (!args.allowUnfiled && !song.artist_id) throw missingArtist(song.title);
          const index = state.songs.findIndex((entry) => entry.id === song.id);
          if (index >= 0) state.songs[index] = song;
          else state.songs.push(song);
          return clone(song);
        }
        case "delete_song":
          state.songs = state.songs.filter((entry) => entry.id !== args.id);
          return null;
        case "save_setlist": {
          state.saveSetlistCalls += 1;
          if (
            state.failSaveSetlistAt !== null &&
            state.saveSetlistCalls === state.failSaveSetlistAt
          ) {
            throw new Error("disk full");
          }
          const setlist = clone(args.setlist);
          setlist.title = String(setlist.title).trim();
          if (!setlist.title) throw new Error("setlist title must not be empty");
          if (!args.allowUnfiled && !setlist.artist_id) {
            throw missingArtist(setlist.title);
          }
          validateArtist({
            id: "",
            name: "fake owner",
            logo: setlist.logo,
          });
          for (const item of setlist.items) {
            if ("Song" in item) {
              validateSong(item.Song);
            } else {
              const total = item.Break.duration_secs;
              if (!Number.isInteger(total) || total < 0 || total > 36000) {
                throw new Error("break length must be between 0 and 36000 seconds");
              }
              if (trimmedLength(item.Break.label) > 24) {
                throw new Error("break label must be at most 24 characters");
              }
              if (trimmedLength(item.Break.note) > 140) {
                throw new Error("break comment must be at most 140 characters");
              }
            }
          }
          const index = state.setlists.findIndex((entry) => entry.id === setlist.id);
          if (index >= 0) state.setlists[index] = setlist;
          else state.setlists.push(setlist);
          return clone(setlist);
        }
        case "get_setlist": {
          const setlist = state.setlists.find((entry) => entry.id === args.id);
          if (!setlist) throw new Error("setlist not found");
          return clone(setlist);
        }
        case "delete_setlist": {
          if (state.failDeleteSetlist) throw new Error("delete failed");
          state.setlists = state.setlists.filter((entry) => entry.id !== args.id);
          return null;
        }
        case "setlist_duration": {
          const setlist = state.setlists.find((entry) => entry.id === args.setlistId);
          if (!setlist) throw new Error("setlist not found");
          return setlist.items.reduce(
            (total: number, item: any) =>
              total +
              ("Song" in item ? (item.Song.duration_secs ?? 0) : item.Break.duration_secs),
            0,
          );
        }
        case "reorder_items": {
          const setlist = state.setlists.find((entry) => entry.id === args.setlistId);
          if (!setlist) throw new Error("setlist not found");
          const from = Number(args.from);
          const to = Number(args.to);
          if (
            !Number.isInteger(from) ||
            !Number.isInteger(to) ||
            from < 0 ||
            to < 0 ||
            from >= setlist.items.length ||
            to >= setlist.items.length
          ) {
            throw new Error("cannot move item out of bounds");
          }
          const [item] = setlist.items.splice(from, 1);
          setlist.items.splice(to, 0, item);
          return clone(setlist);
        }
        case "import_logo": {
          state.importCounter += 1;
          const name = `imported-${state.importCounter}.png`;
          if (Array.isArray(args.bytes)) state.logoFiles[name] = args.bytes;
          return name;
        }
        case "remove_logo": {
          // Mirrors the backend: a still-referenced file is kept, not deleted.
          const name = String(args.fileName ?? "");
          const referenced =
            state.artists.some((artist) => artist.logo?.file_name === name) ||
            state.setlists.some((setlist) => setlist.logo?.file_name === name);
          if (!referenced && name in state.logoFiles) {
            delete state.logoFiles[name];
            state.removedLogos.push(name);
          }
          return null;
        }
        case "render_vector_pdf": {
          // Fixed %PDF bytes; calls are recorded so specs can assert the
          // frontend wiring without a real typst render.
          state.vectorPdfCalls.push({
            setlistId: args.setlist?.id,
            logoFileName: args.logoFileName ?? null,
            hasLogoBytes: Array.isArray(args.logoBytes) && args.logoBytes.length > 0,
          });
          return Array.from(new TextEncoder().encode("%PDF-1.7 fake-vector-pdf\n"));
        }
        case "plugin:path|resolve_directory":
          return "/fake-app-data";
        case "plugin:path|join":
          return (args.paths as string[]).join("/");
        case "plugin:fs|read_file": {
          const name = String(args.path).split("/").pop() ?? "";
          const bytes = state.backupFiles[name] ?? state.logoFiles[name];
          if (!bytes) throw new Error("No such file or directory");
          return bytes;
        }
        case "plugin:dialog|open":
          return state.backupOpenPath;
        // plugin-dialog `save()` invokes { options } with defaultPath/filters.
        case "plugin:dialog|save": {
          if (state.dialogSaveCanceled) return null;
          if (state.dialogSaveFails) throw new Error("save dialog failed");
          const options = args?.options ?? {};
          const ext =
            options.filters?.[0]?.extensions?.[0] ??
            String(options.defaultPath ?? "").split(".").pop() ??
            "txt";
          const base =
            String(options.defaultPath ?? "").split(/[\\/]/).pop() || `out.${ext}`;
          return `/fake-export/${base.includes(".") ? base : `out.${ext}`}`;
        }
        // plugin-fs `writeFile` invokes with the bytes as args and the path
        // percent-encoded in the invoke headers (third argument).
        case "plugin:fs|write_file": {
          const headerPath = opts?.headers?.path;
          const path = headerPath
            ? decodeURIComponent(headerPath)
            : typeof args?.path === "string"
              ? args.path
              : "/fake-export/out";
          const bytes =
            args instanceof Uint8Array
              ? Array.from(args)
              : args instanceof ArrayBuffer
                ? Array.from(new Uint8Array(args))
                : Array.isArray(args)
                  ? Array.from(args)
                  : [];
          state.exports[path] = bytes;
          return null;
        }
        case "plugin:opener|open_path":
          return null;
        default:
          throw new Error(`Unsupported fake command: ${cmd}`);
      }
    };

    (window as any).__TAURI_INTERNALS__ = { invoke };
    (window as any).__STAGESHEET_FAKE__ = {
      saveSetlistCalls: () => state.saveSetlistCalls,
      setFailSaveSetlistAt: (call: number | null) => {
        state.failSaveSetlistAt = call;
      },
      setFailDeleteSetlist: (value: boolean) => {
        state.failDeleteSetlist = value;
      },
      removedLogos: () => [...state.removedLogos],
      vectorPdfCalls: () => clone(state.vectorPdfCalls),
      logoFileNames: () => Object.keys(state.logoFiles),
      setBackupFile: (path: string, text: string) => {
        const name = path.split("/").pop() ?? path;
        state.backupFiles[name] = Array.from(new TextEncoder().encode(text));
        state.backupOpenPath = path;
      },
      setDialogSaveCanceled: (value: boolean) => {
        state.dialogSaveCanceled = value;
      },
      setDialogSaveFails: (value: boolean) => {
        state.dialogSaveFails = value;
      },
      // Simulates a record change made outside this window between a
      // restore and its Undo restore (backend-only; caches reload on undo).
      upsertFakeSong: (song: any) => {
        const index = state.songs.findIndex((entry: any) => entry.id === song.id);
        if (index >= 0) state.songs[index] = clone(song);
        else state.songs.push(clone(song));
      },
      removeFakeSong: (id: string) => {
        state.songs = state.songs.filter((entry: any) => entry.id !== id);
      },
      snapshot: () =>
        clone({
          artists: state.artists,
          songs: state.songs,
          setlists: state.setlists,
        }),
      exports: () => clone(state.exports),
    };
  }, seed);
  await page.goto("/");
  await expect(page.locator("#setlist-sheet")).toBeVisible();
}

export async function enterArtist(
  page: Page,
  artistId: string,
  landingVisible = true,
): Promise<void> {
  if (landingVisible) {
    await page
      .locator(`.landing-row[data-artist-id="${artistId}"] .landing-artist`)
      .click();
    await expect(page.locator("#landing-overlay")).toBeHidden();
  } else {
    await page.locator("#setlist-artist-filter").selectOption(artistId);
  }
  await cancelUnfiledAssignOffer(page);
}

/**
 * Scope entry offers to assign truly unfiled records (#41: custom dialog, no
 * longer a native confirm Playwright would auto-dismiss). Decline it when it
 * appears — the pre-migration harness behaviour — so specs start from a
 * settled workspace. Seeds without unfiled records simply time out the wait.
 */
export async function cancelUnfiledAssignOffer(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Assign unfiled records?" });
  const appeared = await dialog
    .waitFor({ state: "visible", timeout: 2000 })
    .then(() => true)
    .catch(() => false);
  if (!appeared) return;
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(dialog).toBeHidden();
}

export async function selectSetlist(page: Page, setlistId: string): Promise<void> {
  await page.locator("#setlist-select").selectOption(setlistId);
  await expect(page.locator("#setlist-select")).toHaveValue(setlistId);
}

export async function fakeSnapshot(page: Page): Promise<{
  artists: Artist[];
  songs: Song[];
  setlists: Setlist[];
}> {
  return page.evaluate(() => (window as any).__STAGESHEET_FAKE__.snapshot());
}
