import { expect, test, type Page } from "@playwright/test";

import {
  enterArtist,
  fakeSnapshot,
  makeArtist,
  makeSetlist,
  makeSong,
  monthDate,
  openApp,
  type Seed,
} from "./support";

// Issue #53 slice 2: artist-delete undo. Written against the slice 1
// contract — `pushSessionUndo` shows a 44px Undo button labelled
// `Undo delete of artist “<name>”` beside the status line.

const ARTIST_A = "artist-a";
const ARTIST_B = "artist-b";

const OPENER = makeSong({
  id: "song-opener",
  title: "Opener",
  artist: "The Band",
  artist_id: ARTIST_A,
});
const CLOSER = makeSong({
  id: "song-closer",
  title: "Closer",
  artist: "The Band",
  artist_id: ARTIST_A,
});
// Unfiled at snapshot time (no artist_id, only legacy text): nothing to
// null, and no re-file offer on undo.
const LEGACY = makeSong({
  id: "song-legacy",
  title: "Legacy Tune",
  artist: "The Band",
  artist_id: null,
});

function seed(logoFileName: string | null = null): Seed {
  return {
    artists: [
      makeArtist(ARTIST_A, "The Band", logoFileName),
      makeArtist(ARTIST_B, "Guest Artist"),
    ],
    songs: [OPENER, CLOSER, LEGACY],
    setlists: [
      makeSetlist({
        id: "set-current",
        title: "Current Gig",
        artist_id: ARTIST_A,
        date: monthDate(0),
        items: [{ Song: OPENER }],
        updated_at: "2026-01-05T00:00:00.000Z",
      }),
      makeSetlist({
        id: "set-future",
        title: "Future Gig",
        artist_id: ARTIST_A,
        date: monthDate(1),
        items: [{ Song: CLOSER }],
        updated_at: "2026-01-04T00:00:00.000Z",
      }),
      makeSetlist({
        id: "set-guest",
        title: "Guest Set",
        artist_id: ARTIST_B,
        date: monthDate(3),
        items: [{ Song: OPENER }],
      }),
      makeSetlist({
        id: "set-unfiled",
        title: "Loose Set",
        artist_id: null,
      }),
    ],
    ...(logoFileName ? { logoFiles: { [logoFileName]: [137, 80, 78, 71] } } : {}),
  };
}

function undoButton(page: Page) {
  // By id: the landing mirror carries the same aria-label while both exist.
  return page.locator("#undo-delete");
}

/** Landing-side mirror of the Undo offer, reachable while the overlay is up. */
function landingUndoButton(page: Page) {
  return page.locator("#landing-undo-delete");
}

async function deleteArtistFromLanding(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Delete artist The Band" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete artist?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** Reopens the landing page and deletes artist A from there. */
async function reopenLandingAndDeleteArtist(page: Page): Promise<void> {
  await page.locator("#setlist-artist-filter").selectOption("__landing__");
  await expect(page.locator("#landing-overlay")).toBeVisible();
  await deleteArtistFromLanding(page);
}

/** Closes the reopened landing page after the delete's Unfiled fallback. */
async function closeFallbackLanding(page: Page): Promise<void> {
  // The delete's own fallback lands in the Unfiled scope without going
  // through scope entry; Escape closes the reopened landing page.
  await page.keyboard.press("Escape");
  await expect(page.locator("#landing-overlay")).toBeHidden();
  await expect(page.locator("#setlist-artist-filter")).toHaveValue("__unfiled__");
}

/** Enters artist A, reopens the landing page, and deletes A from there. */
async function deleteActiveArtist(page: Page): Promise<void> {
  await enterArtist(page, ARTIST_A);
  await reopenLandingAndDeleteArtist(page);
  await closeFallbackLanding(page);
}

test("undo restores the artist, re-files references, and defers logo removal", async ({
  page,
}) => {
  await openApp(page, seed("band.png"));

  await page.getByRole("button", { name: "Delete artist The Band" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete artist?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".choice-dialog-body")).toHaveText(
    "Delete artist “The Band”? 2 songs and 2 setlists will become unfiled.",
  );
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator("#status")).toContainText(
    "Deleted artist “The Band”. 2 songs and 2 setlists are now unfiled.",
  );
  await expect(undoButton(page)).toBeVisible();

  let snapshot = await fakeSnapshot(page);
  expect(snapshot.artists.map((artist) => artist.id)).toEqual([ARTIST_B]);
  expect(snapshot.songs.find((song) => song.id === OPENER.id)?.artist_id).toBeNull();
  expect(snapshot.songs.find((song) => song.id === CLOSER.id)?.artist_id).toBeNull();
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-current")?.artist_id).toBeNull();
  // Deferred to the undo entry: not removed while the offer is alive.
  expect(await page.evaluate(() => (window as any).__STAGESHEET_FAKE__.removedLogos())).not.toContain(
    "band.png",
  );
  expect(await page.evaluate(() => (window as any).__STAGESHEET_FAKE__.logoFileNames())).toContain(
    "band.png",
  );

  // Deleted from the landing: the workspace button is inert behind the
  // overlay, so click the landing mirror (dismisses into Unfiled first).
  await expect(landingUndoButton(page)).toBeVisible();
  await landingUndoButton(page).click();

  await expect(page.locator("#status")).toContainText(
    "Restored artist “The Band” and re-filed 2 of 2 songs and re-filed 2 of 2 setlists.",
  );
  await expect(undoButton(page)).toBeHidden();

  snapshot = await fakeSnapshot(page);
  expect(snapshot.artists.map((artist) => artist.id)).toContain(ARTIST_A);
  expect(snapshot.songs.find((song) => song.id === OPENER.id)?.artist_id).toBe(ARTIST_A);
  expect(snapshot.songs.find((song) => song.id === CLOSER.id)?.artist_id).toBe(ARTIST_A);
  expect(snapshot.songs.find((song) => song.id === LEGACY.id)?.artist_id).toBeNull();
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-current")?.artist_id).toBe(
    ARTIST_A,
  );
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-future")?.artist_id).toBe(
    ARTIST_A,
  );
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-guest")?.artist_id).toBe(ARTIST_B);
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-unfiled")?.artist_id).toBeNull();
  // Undo never removes the logo; the file the snapshot points at survived.
  expect(await page.evaluate(() => (window as any).__STAGESHEET_FAKE__.removedLogos())).not.toContain(
    "band.png",
  );
});

test("interim filing elsewhere skips by name and is not overwritten", async ({ page }) => {
  await openApp(page, seed());
  await deleteActiveArtist(page);

  // The fallback scope kept the fresh entry alive.
  await expect(undoButton(page)).toBeVisible();

  // Interim edit in the Unfiled scope: file Opener under Guest Artist.
  const openerRow = page.locator("#song-list .song-item", { hasText: "Opener" });
  await openerRow.getByRole("button", { name: "Edit Opener in the library" }).click();
  const editor = page.locator("form.song-item-editor");
  await editor.locator("select").selectOption(ARTIST_B);
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("#status")).toContainText("Filed “Opener” under Guest Artist.");
  await expect(page.getByRole("dialog")).toBeHidden();

  await undoButton(page).click();

  await expect(page.locator("#status")).toContainText(
    "re-filed 1 of 2 songs and re-filed 2 of 2 setlists.",
  );
  await expect(page.locator("#status")).toContainText(
    "Skipped “Opener”: changed since the delete.",
  );
  await expect(undoButton(page)).toBeHidden();

  const snapshot = await fakeSnapshot(page);
  expect(snapshot.artists.map((artist) => artist.id)).toContain(ARTIST_A);
  expect(snapshot.songs.find((song) => song.id === OPENER.id)?.artist_id).toBe(ARTIST_B);
  expect(snapshot.songs.find((song) => song.id === CLOSER.id)?.artist_id).toBe(ARTIST_A);
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-current")?.artist_id).toBe(
    ARTIST_A,
  );
});

test("interim delete skips as no longer exists and is not resurrected", async ({ page }) => {
  await openApp(page, seed());
  await deleteActiveArtist(page);
  await expect(undoButton(page)).toBeVisible();

  // Interim delete reaches the backend outside the app cache; the undo
  // attempt's freshness re-read must see the record as absent.
  await page.evaluate(async () => {
    await (window as any).__TAURI_INTERNALS__.invoke("delete_song", { id: "song-closer" });
  });

  await undoButton(page).click();

  await expect(page.locator("#status")).toContainText(
    "Skipped “Closer”: no longer exists.",
  );
  await expect(page.locator("#status")).toContainText(
    "re-filed 1 of 2 songs and re-filed 2 of 2 setlists.",
  );

  const snapshot = await fakeSnapshot(page);
  expect(snapshot.songs.map((song) => song.id)).not.toContain(CLOSER.id);
  expect(snapshot.songs.find((song) => song.id === OPENER.id)?.artist_id).toBe(ARTIST_A);
});

test("a record whose nulling failed re-files as a no-op success", async ({ page }) => {
  await openApp(page, seed());
  // Fail the first setlist save from here: the Current Gig nulling write
  // during the delete (the cache is sorted newest-first).
  await page.evaluate(() => {
    const fake = (window as any).__STAGESHEET_FAKE__;
    fake.setFailSaveSetlistAt(fake.saveSetlistCalls() + 1);
  });

  await deleteArtistFromLanding(page);

  await expect(page.locator("#status")).toContainText("Some references could not be cleared");
  let snapshot = await fakeSnapshot(page);
  expect(snapshot.artists.map((artist) => artist.id)).not.toContain(ARTIST_A);
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-current")?.artist_id).toBe(
    ARTIST_A,
  );
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-future")?.artist_id).toBeNull();

  await expect(undoButton(page)).toBeVisible();
  await expect(landingUndoButton(page)).toBeVisible();
  await landingUndoButton(page).click();

  await expect(page.locator("#status")).toContainText(
    "Restored artist “The Band” and re-filed 2 of 2 songs and re-filed 2 of 2 setlists.",
  );
  await expect(page.locator("#status")).not.toContainText("failed:");

  snapshot = await fakeSnapshot(page);
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-current")?.artist_id).toBe(
    ARTIST_A,
  );
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-future")?.artist_id).toBe(
    ARTIST_A,
  );
});

test("unfiled snapshots get no re-file, but the artist entry is always offered", async ({
  page,
}) => {
  await openApp(page, {
    artists: [makeArtist(ARTIST_A, "The Band")],
    songs: [LEGACY],
    setlists: [makeSetlist({ id: "set-unfiled", title: "Loose Set", artist_id: null })],
  });

  await page.getByRole("button", { name: "Delete artist The Band" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete artist?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".choice-dialog-body")).toHaveText(
    "Delete artist “The Band”? 0 songs and 0 setlists will become unfiled.",
  );
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect(undoButton(page)).toBeVisible();
  await expect(landingUndoButton(page)).toBeVisible();
  await landingUndoButton(page).click();

  await expect(page.locator("#status")).toContainText("Restored artist “The Band”.");
  const snapshot = await fakeSnapshot(page);
  expect(snapshot.artists.map((artist) => artist.id)).toEqual([ARTIST_A]);
  expect(snapshot.songs.find((song) => song.id === LEGACY.id)?.artist_id).toBeNull();
  expect(snapshot.setlists.find((setlist) => setlist.id === "set-unfiled")?.artist_id).toBeNull();
});

test("clean open setlist reloads from the restored cache on undo", async ({ page }) => {
  await openApp(page, seed());
  await enterArtist(page, ARTIST_A);
  await page.locator("#setlist-select").selectOption("set-current");
  await expect(page.locator("#setlist-title")).toHaveValue("Current Gig");

  await reopenLandingAndDeleteArtist(page);
  await closeFallbackLanding(page);
  await expect(page.locator("#setlist-fileunder")).toBeVisible();

  await undoButton(page).click();

  await expect(page.locator("#status")).toContainText("Restored artist “The Band”");
  await expect(page.locator("#setlist-fileunder")).toBeHidden();
  await expect(page.locator("#setlist-title")).toHaveValue("Current Gig");
  await expect(page.locator("#dirty-indicator")).toBeHidden();
});

test("dirty open draft gets its nulled assignment back, still unsaved", async ({ page }) => {
  await openApp(page, seed());
  await enterArtist(page, ARTIST_A);
  await page.locator("#setlist-select").selectOption("set-current");
  await page.locator("#setlist-title").fill("Edited Gig");
  await expect(page.locator("#dirty-indicator")).toBeVisible();

  await reopenLandingAndDeleteArtist(page);
  await closeFallbackLanding(page);
  // The delete nulled the draft's assignment but kept the edit.
  await expect(page.locator("#setlist-title")).toHaveValue("Edited Gig");
  await expect(page.locator("#dirty-indicator")).toBeVisible();

  await undoButton(page).click();

  await expect(page.locator("#status")).toContainText("save to apply");
  await expect(page.locator("#setlist-title")).toHaveValue("Edited Gig");
  await expect(page.locator("#dirty-indicator")).toBeVisible();

  const snapshot = await fakeSnapshot(page);
  const current = snapshot.setlists.find((setlist) => setlist.id === "set-current");
  expect(current?.artist_id).toBe(ARTIST_A);
  // The draft edit was never auto-saved by undo.
  expect(current?.title).toBe("Current Gig");
});
