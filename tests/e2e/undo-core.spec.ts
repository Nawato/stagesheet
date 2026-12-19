/**
 * Delete-undo core (issue #53 slice 1): session-only Undo for song/setlist
 * deletes, driven through the real confirm dialogs against the in-memory
 * fake (`support.ts`). The fake's referenced-aware `remove_logo` and
 * `failSaveSetlistAt` hook make the deferred-logo and pending-retry cases
 * observable; real Tauri storage stays manual desktop QA.
 *
 * The id-exists-again skip (`Skipped “<title>”: it exists again.`) is not
 * constructible through the UI + fake: Add/Duplicate/Paste always mint fresh
 * ids, and every path that would re-adopt a record into the app cache
 * (scope switch/entry, restore) expires the undo stack first. The freshness
 * branch therefore has no E2E here by construction, not by omission.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  enterArtist,
  fakeSnapshot,
  makeArtist,
  makeSetlist,
  makeSong,
  monthDate,
  openApp,
  selectSetlist,
  type Seed,
} from "./support";

const ARTIST_A = "artist-a";
const ARTIST_B = "artist-b";
const GIG_LOGO = "gig-logo.png";

// Solid 8x8 PNG (same bytes the Feature 30 specs use for stored logos).
const RED_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC";
const pngBytes = (base64: string): number[] => Array.from(Buffer.from(base64, "base64"));

const OPENER = makeSong({
  id: "song-opener",
  title: "Opener",
  artist: "The Band",
  artist_id: ARTIST_A,
  duration_secs: 240,
});
const CLOSER = makeSong({
  id: "song-closer",
  title: "Closer",
  artist: "The Band",
  artist_id: ARTIST_A,
  duration_secs: 300,
});
const LONELY = makeSong({
  id: "song-lonely",
  title: "Lonely Tune",
  artist: "The Band",
  artist_id: ARTIST_A,
  capo: "4",
});

function songSeed(): Seed {
  return {
    artists: [makeArtist(ARTIST_A, "The Band"), makeArtist(ARTIST_B, "Guest Artist")],
    songs: [OPENER, CLOSER, LONELY],
    setlists: [
      makeSetlist({
        id: "set-current",
        title: "Current Gig",
        artist_id: ARTIST_A,
        date: monthDate(0),
        items: [{ Song: OPENER }],
      }),
    ],
  };
}

function setlistSeed(): Seed {
  return {
    artists: [makeArtist(ARTIST_A, "The Band"), makeArtist(ARTIST_B, "Guest Artist")],
    songs: [OPENER],
    setlists: [
      makeSetlist({
        id: "set-current",
        title: "Current Gig",
        artist_id: ARTIST_A,
        date: monthDate(0),
        venue: "Matrix",
        items: [{ Song: OPENER }],
        updated_at: "2026-01-05T00:00:00.000Z",
      }),
      makeSetlist({
        id: "set-other",
        title: "Other Gig",
        artist_id: ARTIST_A,
        date: monthDate(1),
        items: [],
        updated_at: "2026-01-04T00:00:00.000Z",
      }),
    ],
  };
}

function logoSeed(): Seed {
  return {
    ...setlistSeed(),
    setlists: [
      makeSetlist({
        id: "set-logo",
        title: "Logo Gig",
        artist_id: ARTIST_A,
        date: monthDate(0),
        venue: "Matrix",
        items: [{ Song: OPENER }],
        logo: { file_name: GIG_LOGO, width_mm: 40, alignment: "Center" },
        updated_at: "2026-01-05T00:00:00.000Z",
      }),
      makeSetlist({
        id: "set-other",
        title: "Other Gig",
        artist_id: ARTIST_A,
        date: monthDate(1),
        items: [],
        updated_at: "2026-01-04T00:00:00.000Z",
      }),
    ],
    logoFiles: { [GIG_LOGO]: pngBytes(RED_PNG) },
  };
}

async function logoFileNames(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).__STAGESHEET_FAKE__.logoFileNames());
}

async function removedLogos(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).__STAGESHEET_FAKE__.removedLogos());
}

async function saveSetlistCalls(page: Page): Promise<number> {
  return page.evaluate(() => (window as any).__STAGESHEET_FAKE__.saveSetlistCalls());
}

async function deleteCurrentSetlist(page: Page): Promise<void> {
  await page.locator("#delete-setlist").click();
  const dialog = page.getByRole("dialog", { name: "Delete setlist?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("song delete offers Undo and restores the same id and scope count", async ({ page }) => {
  await openApp(page, songSeed());
  await enterArtist(page, ARTIST_A);
  await expect(page.locator("#song-count")).toHaveText("3");
  await expect(page.locator("#dirty-indicator")).toBeHidden();

  await page.getByRole("button", { name: "Remove Lonely Tune from the library" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove song?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".choice-dialog-body")).toHaveText(
    "Remove “Lonely Tune” from the library? Setlists keep their own copies.",
  );
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog).toBeHidden();

  expect((await fakeSnapshot(page)).songs.map((song) => song.id)).not.toContain("song-lonely");
  await expect(page.locator("#song-count")).toHaveText("2");
  // An idle undo entry is not unsaved work and never steals focus on appear.
  await expect(page.locator("#dirty-indicator")).toBeHidden();
  const undo = page.locator("#undo-delete");
  await expect(undo).toBeVisible();
  await expect(undo).toHaveAttribute("aria-label", "Undo delete of “Lonely Tune”");
  await expect(undo).not.toBeFocused();

  await undo.click();
  await expect(page.locator("#status")).toContainText("Restored “Lonely Tune”.");
  await expect(page.locator("#status")).toHaveAttribute("data-kind", "success");
  await expect(undo).toBeHidden();
  // Consuming the last entry hides the clicked button: focus is rescued to
  // the scope switcher instead of dropping to <body> (#53 review major).
  await expect(page.locator("#setlist-artist-filter")).toBeFocused();
  await expect(page.locator("#song-count")).toHaveText("3");

  const restored = (await fakeSnapshot(page)).songs.find((song) => song.id === "song-lonely");
  expect(restored).toMatchObject({ title: "Lonely Tune", artist_id: ARTIST_A, capo: "4" });
});

test("undo stack is LIFO and reveals the next entry after a restore", async ({ page }) => {
  await openApp(page, songSeed());
  await enterArtist(page, ARTIST_A);

  for (const title of ["Lonely Tune", "Closer"]) {
    await page.getByRole("button", { name: `Remove ${title} from the library` }).click();
    const dialog = page.getByRole("dialog", { name: "Remove song?" });
    await dialog.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  await expect(page.locator("#song-count")).toHaveText("1");

  const undo = page.locator("#undo-delete");
  await expect(undo).toHaveAttribute("aria-label", "Undo delete of “Closer”");
  await undo.click();
  await expect(page.locator("#status")).toContainText("Restored “Closer”.");
  await expect(undo).toBeVisible();
  await expect(undo).toHaveAttribute("aria-label", "Undo delete of “Lonely Tune”");

  await undo.click();
  await expect(page.locator("#status")).toContainText("Restored “Lonely Tune”.");
  await expect(undo).toBeHidden();
  await expect(page.locator("#song-count")).toHaveText("3");
});

test("setlist undo restores the persisted version, not pre-delete draft edits", async ({
  page,
}) => {
  await openApp(page, setlistSeed());
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-current");
  await page.locator("#setlist-venue").fill("Edited Venue");
  await expect(page.locator("#dirty-indicator")).toBeVisible();

  await page.locator("#delete-setlist").click();
  const dialog = page.getByRole("dialog", { name: "Delete setlist?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".choice-dialog-body")).toHaveText(
    "Delete “Current Gig”? You can undo this from the status line right after.",
  );
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toBeHidden();

  expect((await fakeSnapshot(page)).setlists.map((setlist) => setlist.id)).not.toContain(
    "set-current",
  );
  await expect(page.locator("#setlist-select")).toHaveValue("set-other");
  const undo = page.locator("#undo-delete");
  await expect(undo).toBeVisible();
  await expect(undo).toHaveAttribute("aria-label", "Undo delete of “Current Gig”");

  await undo.click();
  await expect(page.locator("#status")).toContainText(
    "Restored “Current Gig” — unsaved changes from before the delete were not kept.",
  );
  await expect(page.locator("#status")).toHaveAttribute("data-kind", "success");
  await expect(undo).toBeHidden();

  const restored = (await fakeSnapshot(page)).setlists.find(
    (setlist) => setlist.id === "set-current",
  );
  expect(restored?.venue).toBe("Matrix");
  expect(restored?.items).toEqual([{ Song: OPENER }]);
  await expect(page.locator('#setlist-select option[value="set-current"]')).toHaveCount(1);
  // Undo never changes the current selection.
  await expect(page.locator("#setlist-select")).toHaveValue("set-other");
});

test("failed setlist delete pushes no undo entry", async ({ page }) => {
  await openApp(page, setlistSeed());
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-current");
  await page.evaluate(() => (window as any).__STAGESHEET_FAKE__.setFailDeleteSetlist(true));

  await page.locator("#delete-setlist").click();
  const dialog = page.getByRole("dialog", { name: "Delete setlist?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator("#status")).toContainText("Could not delete: delete failed");
  await expect(page.locator("#status")).toHaveAttribute("data-kind", "error");
  await expect(page.locator("#undo-delete")).toBeHidden();
  expect((await fakeSnapshot(page)).setlists.map((setlist) => setlist.id)).toContain(
    "set-current",
  );
});

test("unfiled song delete offers no Undo", async ({ page }) => {
  const loose = makeSong({ id: "song-loose", title: "Loose Tune", artist: null, artist_id: null });
  await openApp(page, {
    artists: [makeArtist(ARTIST_A, "The Band"), makeArtist(ARTIST_B, "Guest Artist")],
    songs: [OPENER, loose],
    setlists: [makeSetlist({ id: "set-current", title: "Current Gig", artist_id: ARTIST_A })],
  });
  await enterArtist(page, ARTIST_A);
  await page.locator("#setlist-artist-filter").selectOption("__unfiled__");
  await expect(page.locator("#status")).toContainText("Switched to Unfiled scope.");

  await page.getByRole("button", { name: "Remove Loose Tune from the library" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove song?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator("#status")).toContainText("Removed “Loose Tune” from the library.");
  await expect(page.locator("#undo-delete")).toBeHidden();
  expect((await fakeSnapshot(page)).songs.map((song) => song.id)).not.toContain("song-loose");
});

test("unfiled setlist delete offers no Undo", async ({ page }) => {
  await openApp(page, {
    artists: [makeArtist(ARTIST_A, "The Band"), makeArtist(ARTIST_B, "Guest Artist")],
    songs: [OPENER],
    setlists: [
      makeSetlist({ id: "set-current", title: "Current Gig", artist_id: ARTIST_A }),
      makeSetlist({
        id: "set-loose",
        title: "Loose Set",
        artist_id: null,
        items: [{ Song: OPENER }],
      }),
    ],
  });
  await enterArtist(page, ARTIST_A);
  await page.locator("#setlist-artist-filter").selectOption("__unfiled__");
  await expect(page.locator("#setlist-select")).toHaveValue("set-loose");

  await page.locator("#delete-setlist").click();
  const dialog = page.getByRole("dialog", { name: "Delete setlist?" });
  await expect(dialog.locator(".choice-dialog-body")).toHaveText(
    "Delete “Loose Set”? This cannot be undone.",
  );
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator("#undo-delete")).toBeHidden();
  expect((await fakeSnapshot(page)).setlists.map((setlist) => setlist.id)).not.toContain(
    "set-loose",
  );
});

test("undoable setlist delete defers its logo removal and undo never calls it", async ({
  page,
}) => {
  await openApp(page, logoSeed());
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-logo");
  await expect.poll(() => logoFileNames(page)).toContain(GIG_LOGO);

  await deleteCurrentSetlist(page);

  // Retained while the entry is pending: the immediate removal is deferred.
  await expect(page.locator("#undo-delete")).toBeVisible();
  expect(await logoFileNames(page)).toContain(GIG_LOGO);
  expect(await removedLogos(page)).not.toContain(GIG_LOGO);

  await page.locator("#undo-delete").click();
  await expect(page.locator("#status")).toContainText("Restored “Logo Gig”.");
  await expect(page.locator("#undo-delete")).toBeHidden();

  const restored = (await fakeSnapshot(page)).setlists.find(
    (setlist) => setlist.id === "set-logo",
  );
  expect(restored?.logo.file_name).toBe(GIG_LOGO);
  expect(await logoFileNames(page)).toContain(GIG_LOGO);
  expect(await removedLogos(page)).not.toContain(GIG_LOGO);
});

test("scope switch expires the entry and runs the deferred logo removal", async ({ page }) => {
  await openApp(page, logoSeed());
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-logo");

  await deleteCurrentSetlist(page);
  await expect(page.locator("#undo-delete")).toBeVisible();
  expect(await logoFileNames(page)).toContain(GIG_LOGO);

  await page.locator("#setlist-artist-filter").selectOption(ARTIST_B);
  await expect(page.locator("#status")).toContainText("Switched to Guest Artist scope.");
  await expect(page.locator("#undo-delete")).toBeHidden();
  await expect.poll(() => logoFileNames(page)).not.toContain(GIG_LOGO);
  expect(await removedLogos(page)).toContain(GIG_LOGO);
  // Expiry never resurrects the deleted record.
  expect((await fakeSnapshot(page)).setlists.map((setlist) => setlist.id)).not.toContain(
    "set-logo",
  );
});

test("failed undo write stays pending and retries from the same button", async ({ page }) => {
  await openApp(page, setlistSeed());
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-current");
  await deleteCurrentSetlist(page);
  await expect(page.locator("#undo-delete")).toBeVisible();

  const nextCall = (await saveSetlistCalls(page)) + 1;
  await page.evaluate(
    (call) => (window as any).__STAGESHEET_FAKE__.setFailSaveSetlistAt(call),
    nextCall,
  );
  await page.locator("#undo-delete").click();
  await expect(page.locator("#status")).toContainText(
    "Could not restore “Current Gig”: disk full. Undo again to retry.",
  );
  await expect(page.locator("#status")).toHaveAttribute("data-kind", "error");
  await expect(page.locator("#undo-delete")).toBeVisible();
  // Retry-pending entry: focus stays on the Undo button after the attempt.
  await expect(page.locator("#undo-delete")).toBeFocused();
  expect((await fakeSnapshot(page)).setlists.map((setlist) => setlist.id)).not.toContain(
    "set-current",
  );

  await page.evaluate(() => (window as any).__STAGESHEET_FAKE__.setFailSaveSetlistAt(null));
  await page.locator("#undo-delete").click();
  await expect(page.locator("#status")).toContainText("Restored “Current Gig”.");
  await expect(page.locator("#undo-delete")).toBeHidden();
  expect((await fakeSnapshot(page)).setlists.map((setlist) => setlist.id)).toContain(
    "set-current",
  );
});
