/**
 * #53 slice 3: pre-restore safety snapshot.
 *
 * Restore runs from the landing card, so each flow restores there first
 * (snapshot save accepted/cancelled through the fake dialog) and then
 * enters a scope — which must never clear the snapshot — to reach the
 * Undo restore button beside #status.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  enterArtist,
  fakeSnapshot,
  makeArtist,
  makeSetlist,
  makeSong,
  openApp,
  type Seed,
} from "./support";

const ARTIST_A = "artist-a";
const ARTIST_B = "artist-b";

const OPENER = makeSong({
  id: "song-opener",
  title: "Opener",
  artist: "The Band",
  artist_id: ARTIST_A,
});
const GONE = makeSong({
  id: "song-gone",
  title: "Gone Song",
  artist: "The Band",
  artist_id: ARTIST_A,
});
const CURRENT = makeSetlist({
  id: "set-current",
  title: "Current Gig",
  artist_id: ARTIST_A,
  items: [{ Song: OPENER }],
  updated_at: "2026-01-05T00:00:00.000Z",
});

function seed(guestLogoFileName: string | null = null): Seed {
  return {
    artists: [makeArtist(ARTIST_A, "The Band"), makeArtist(ARTIST_B, "Guest Artist")],
    songs: [OPENER, GONE],
    setlists: [
      CURRENT,
      makeSetlist({
        id: "set-guest",
        title: "Guest Gig",
        artist_id: ARTIST_B,
        logo: { file_name: guestLogoFileName, width_mm: 40, alignment: "Center" },
        updated_at: "2026-01-01T00:00:00.000Z",
      }),
    ],
  };
}

/** Backup whose ids collide with the seed but with restored titles. */
function incomingBackup(): string {
  const opener = { ...OPENER, title: "Opener (restored)" };
  return JSON.stringify({
    schema_version: 2,
    exported_at: "2026-01-02T00:00:00.000Z",
    artists: [makeArtist(ARTIST_A, "The Band"), makeArtist(ARTIST_B, "Guest Artist")],
    songs: [opener],
    setlists: [
      makeSetlist({
        id: CURRENT.id,
        title: "Current Gig (restored)",
        artist_id: ARTIST_A,
        items: [{ Song: opener }],
      }),
    ],
    logos: {},
  });
}

async function setBackupFile(page: Page): Promise<void> {
  await page.evaluate(
    ([path, text]) => (window as any).__STAGESHEET_FAKE__.setBackupFile(path, text),
    ["/fake-backup/restore.json", incomingBackup()] as const,
  );
}

async function setDialogSaveCanceled(page: Page, value: boolean): Promise<void> {
  await page.evaluate(
    (flag) => (window as any).__STAGESHEET_FAKE__.setDialogSaveCanceled(flag),
    value,
  );
}

async function restoreFromLanding(page: Page): Promise<void> {
  await page.locator("#backup-restore").click();
  const dialog = page.getByRole("dialog", { name: "Restore backup?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
}

async function exportedBackup(page: Page, marker: string) {
  return page.evaluate((needle) => {
    const fakeExports = (window as any).__STAGESHEET_FAKE__.exports() as Record<
      string,
      number[]
    >;
    const key = Object.keys(fakeExports).find((entry) => entry.includes(needle));
    if (!key) return null;
    const text = new TextDecoder().decode(new Uint8Array(fakeExports[key]));
    return { key, envelope: JSON.parse(text) };
  }, marker);
}

test("#53 snapshot save accepted: before-restore file holds the pre-restore state", async ({
  page,
}) => {
  await openApp(page, seed("missing.png"));
  await setBackupFile(page);
  await restoreFromLanding(page);

  await expect(page.locator("#status")).toContainText(
    "Restored 2 artists, 1 song and 1 setlist",
  );
  await expect(page.locator("#status")).toContainText("before-restore");
  await expect(page.locator("#status")).toContainText("are not deleted");
  // The guest setlist's missing logo is omitted from the snapshot and
  // reported by name in the restore outcome.
  await expect(page.locator("#status")).toContainText("missing.png");

  const saved = await exportedBackup(page, "before-restore");
  expect(saved, "snapshot file captured by the fake save dialog").not.toBeNull();
  expect(saved!.key).toContain("before-restore");
  expect(saved!.envelope.schema_version).toBe(2);
  expect(saved!.envelope.songs.map((song: any) => song.title)).toEqual([
    "Gone Song",
    "Opener",
  ]);
  const guest = saved!.envelope.setlists.find((entry: any) => entry.id === "set-guest");
  expect(guest.logo.file_name).toBe("missing.png");
  expect(saved!.envelope.logos).toEqual({});

  expect((await fakeSnapshot(page)).songs.find((song) => song.id === OPENER.id)?.title).toBe(
    "Opener (restored)",
  );

  // Entering a scope neither clears the snapshot nor steals focus to it.
  await enterArtist(page, ARTIST_A);
  const undoRestore = page.locator("#undo-restore");
  await expect(undoRestore).toBeVisible();
  await expect(undoRestore).toHaveText("Undo restore");
  expect((await undoRestore.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await expect(undoRestore).not.toBeFocused();
});

test("#53 snapshot save cancelled: restore still runs and Undo restore overwrites, recreates, and leaves new ids", async ({
  page,
}) => {
  await openApp(page, seed());
  await setDialogSaveCanceled(page, true);
  await setBackupFile(page);
  await restoreFromLanding(page);

  await expect(page.locator("#status")).toContainText("kept for this session only");
  expect(await exportedBackup(page, "before-restore")).toBeNull();

  // External changes after the restore: Gone Song deleted, a new song made.
  await page.evaluate(
    (id) => (window as any).__STAGESHEET_FAKE__.removeFakeSong(id),
    GONE.id,
  );
  await page.evaluate(
    (song) => (window as any).__STAGESHEET_FAKE__.upsertFakeSong(song),
    makeSong({ id: "song-new", title: "Created After", artist: "The Band", artist_id: ARTIST_A }),
  );

  await enterArtist(page, ARTIST_A);
  const undoRestore = page.locator("#undo-restore");
  await expect(undoRestore).toBeVisible();
  await undoRestore.click();

  await expect(page.locator("#status")).toContainText("Undid restore");
  await expect(page.locator("#status")).toContainText("were not deleted");
  await expect(undoRestore).toBeHidden();

  const snapshot = await fakeSnapshot(page);
  expect(snapshot.songs.find((song) => song.id === OPENER.id)?.title).toBe("Opener");
  expect(snapshot.songs.map((song) => song.id)).toContain(GONE.id);
  expect(snapshot.songs.map((song) => song.id)).toContain("song-new");
  expect(snapshot.setlists.find((entry) => entry.id === CURRENT.id)?.title).toBe("Current Gig");
});

test("#53 snapshot save failure still restores with the snapshot held in memory", async ({
  page,
}) => {
  await openApp(page, seed());
  await page.evaluate(() => (window as any).__STAGESHEET_FAKE__.setDialogSaveFails(true));
  await setBackupFile(page);
  await restoreFromLanding(page);

  await expect(page.locator("#status")).toContainText("could not be saved");
  await expect(page.locator("#status")).toContainText("kept for this session only");
  expect((await fakeSnapshot(page)).songs.find((song) => song.id === OPENER.id)?.title).toBe(
    "Opener (restored)",
  );

  await enterArtist(page, ARTIST_A);
  await expect(page.locator("#undo-restore")).toBeVisible();
});

test("#53 snapshot survives a scope switch", async ({ page }) => {
  await openApp(page, seed());
  await setDialogSaveCanceled(page, true);
  await setBackupFile(page);
  await restoreFromLanding(page);
  await expect(page.locator("#status")).toContainText("Restored");

  await enterArtist(page, ARTIST_A);
  const undoRestore = page.locator("#undo-restore");
  await expect(undoRestore).toBeVisible();

  await page.locator("#setlist-artist-filter").selectOption(ARTIST_B);
  await expect(page.locator("#status")).toContainText("Switched to Guest Artist scope.");
  await expect(undoRestore).toBeVisible();

  await undoRestore.click();
  await expect(page.locator("#status")).toContainText("Undid restore");
  await expect(undoRestore).toBeHidden();
  expect((await fakeSnapshot(page)).songs.find((song) => song.id === OPENER.id)?.title).toBe(
    "Opener",
  );
});

test("#53 Undo restore reports per-record failures and consumes the snapshot", async ({
  page,
}) => {
  await openApp(page, seed());
  await setDialogSaveCanceled(page, true);
  await setBackupFile(page);
  await restoreFromLanding(page);
  await expect(page.locator("#status")).toContainText("Restored");

  await enterArtist(page, ARTIST_A);
  // The restore saved the one setlist once (call 1); fail its Undo save.
  await page.evaluate(
    (call) => (window as any).__STAGESHEET_FAKE__.setFailSaveSetlistAt(call),
    2,
  );

  const undoRestore = page.locator("#undo-restore");
  await expect(undoRestore).toBeVisible();
  await undoRestore.click();

  await expect(page.locator("#status")).toContainText("1 record rejected");
  await expect(page.locator("#status")).toContainText("Current Gig");
  await expect(undoRestore).toBeHidden();
  // The failed setlist keeps the restored version in the backend.
  expect((await fakeSnapshot(page)).setlists.find((entry) => entry.id === CURRENT.id)?.title).toBe(
    "Current Gig (restored)",
  );
});

// INTEGRATION (parent): slice 1's Undo-delete button does not exist in the
// slice-3 tree yet. This becomes meaningful once slice 1 lands: deleting a
// song offers Undo delete, and the completed restore must clear it.
test("#53 completed restore clears Delete undo (slice-1 integration)", async ({ page }) => {
  await openApp(page, seed());
  await enterArtist(page, ARTIST_A);

  await page.getByRole("button", { name: `Remove ${GONE.title} from the library` }).click();
  const removeDialog = page.getByRole("dialog", { name: "Remove song?" });
  await expect(removeDialog).toBeVisible();
  await removeDialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.locator("#status")).toContainText(GONE.title);

  await page.locator("#setlist-artist-filter").selectOption("__landing__");
  await expect(page.locator("#landing-overlay")).toBeVisible();
  await setDialogSaveCanceled(page, true);
  await setBackupFile(page);
  await restoreFromLanding(page);
  await expect(page.locator("#status")).toContainText("Restored");

  await expect(page.getByRole("button", { name: /Undo delete/ })).toBeHidden();
});
