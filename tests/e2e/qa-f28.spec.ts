import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  enterArtist,
  fakeSnapshot,
  makeArtist,
  makeSetlist,
  makeSong,
  openApp,
  selectSetlist,
  type Seed,
} from "./support";
import type { Setlist, Song } from "../../src/types";

const ARTIST_A = "artist-a";
const ARTIST_B = "artist-b";

const SONG = makeSong({
  id: "song-main",
  title: "Opener",
  artist: "The Band",
  artist_id: ARTIST_A,
  key: "Em",
  tuning: "Drop D",
  capo: "2",
  duration_secs: 240,
  bpm: 120,
  notes: "library note",
});

function artists(): Seed["artists"] {
  return [makeArtist(ARTIST_A, "The Band"), makeArtist(ARTIST_B, "Guest Artist")];
}

async function openSeed(page: Page, seed: Seed): Promise<void> {
  await openApp(page, seed);
  await enterArtist(page, ARTIST_A);
}

function labeledInput(scope: Locator, label: string): Locator {
  return scope
    .locator("label.item-field")
    .filter({ hasText: label })
    .locator("input");
}

function librarySong(snapshot: Awaited<ReturnType<typeof fakeSnapshot>>, id: string) {
  return snapshot.songs.find((song) => song.id === id);
}

function itemSong(setlist: Setlist | undefined, songId: string): Song | undefined {
  if (!setlist) return undefined;
  for (const item of setlist.items) {
    if ("Song" in item && item.Song.id === songId) return item.Song;
  }
  return undefined;
}

/** Opens the library inline editor for `title`, applies `change`, clicks Save. */
async function saveLibraryEdit(
  page: Page,
  title: string,
  change: (editor: Locator) => Promise<void>,
): Promise<void> {
  const row = page.locator("#song-list .song-item", { hasText: title });
  await row.getByRole("button", { name: `Edit ${title} in the library` }).click();
  const editor = page.locator("form.song-item-editor");
  await expect(editor).toBeVisible();
  await change(editor);
  await editor.getByRole("button", { name: "Save" }).click();
}

/** Opens a setlist item's details and fills one labelled field. */
async function editItemField(
  page: Page,
  index: number,
  label: string,
  value: string,
): Promise<Locator> {
  const row = page.locator("#item-list > .item-row").nth(index);
  await row.locator("summary").click();
  const input = labeledInput(row, label);
  await input.fill(value);
  return input;
}

async function expectNoChoiceDialog(page: Page): Promise<void> {
  // Negative gate: give a (buggy) async offer a short window to appear.
  await page.waitForTimeout(250);
  await expect(page.locator(".choice-dialog")).toHaveCount(0);
}

test("F28 library→setlist: Escape keeps copies, Tab+Enter updates both clean targets", async ({
  page,
}) => {
  const diverged: Song = { ...SONG, key: "Am", capo: "5", notes: "gig note" };
  const divergedOther: Song = { ...SONG, key: "Gm", capo: "6", notes: "other gig note" };
  await openSeed(page, {
    artists: artists(),
    songs: [SONG],
    setlists: [
      makeSetlist({
        id: "set-a",
        title: "Alpha Gig",
        artist_id: ARTIST_A,
        items: [{ Song: diverged }],
      }),
      makeSetlist({
        id: "set-b",
        title: "Beta Gig",
        artist_id: ARTIST_A,
        items: [{ Song: divergedOther }],
      }),
      makeSetlist({
        id: "set-guest",
        title: "Guest Set",
        artist_id: ARTIST_B,
        items: [{ Song: diverged }],
      }),
      makeSetlist({
        id: "set-unfiled",
        title: "Loose Set",
        artist_id: null,
        items: [{ Song: diverged }],
      }),
    ],
  });
  // Clean current setlist: included as a normal target, never skipped.
  await selectSetlist(page, "set-a");

  const dialog = page.getByRole("dialog", { name: "Update 2 setlist copies?" });

  // First save: Escape keeps every setlist copy.
  await saveLibraryEdit(page, "Opener", async (editor) => {
    await labeledInput(editor, "Capo").fill("3");
  });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".choice-dialog-body")).toContainText(
    "still have the old gig copy",
  );
  await expect(
    dialog.getByRole("button", { name: "Keep setlist copies" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator("#status")).toContainText("Kept 2 setlist copies unchanged.");

  let snapshot = await fakeSnapshot(page);
  expect(librarySong(snapshot, SONG.id)?.capo).toBe("3");
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-a"),
      SONG.id,
    )?.capo,
  ).toBe("5");
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-b"),
      SONG.id,
    )?.capo,
  ).toBe("6");

  // Repeat save: Tab to Update, Enter activates it.
  await saveLibraryEdit(page, "Opener", async (editor) => {
    await labeledInput(editor, "Capo").fill("4");
  });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Update 2 copies" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.locator("#status")).toContainText("Updated “Opener” in 2 setlists.");

  snapshot = await fakeSnapshot(page);
  const saved = librarySong(snapshot, SONG.id);
  expect(saved?.capo).toBe("4");
  // Both clean in-scope targets now hold the saved song verbatim.
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-a"),
      SONG.id,
    ),
  ).toEqual(saved);
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-b"),
      SONG.id,
    ),
  ).toEqual(saved);
  // Other-artist and unfiled copies are never targeted.
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-guest"),
      SONG.id,
    ),
  ).toEqual(diverged);
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-unfiled"),
      SONG.id,
    ),
  ).toEqual(diverged);
  // The clean current setlist re-renders with the propagated capo.
  await expect(page.locator("#setlist-sheet")).toContainText("Capo 4");
});

test("F28 choice dialog: inert background, focus trap, Escape always keeps, Enter on Keep keeps", async ({
  page,
}) => {
  const diverged: Song = { ...SONG, capo: "5" };
  await openSeed(page, {
    artists: artists(),
    songs: [SONG],
    setlists: [
      makeSetlist({
        id: "set-a",
        title: "Alpha Gig",
        artist_id: ARTIST_A,
        items: [{ Song: diverged }],
      }),
    ],
  });
  await selectSetlist(page, "set-a");

  const dialog = page.getByRole("dialog", { name: "Update 1 setlist copy?" });
  await saveLibraryEdit(page, "Opener", async (editor) => {
    await labeledInput(editor, "Capo").fill("3");
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");

  // Background guard: header and main are inert while the dialog is open.
  await expect(page.locator(".app-shell > header")).toHaveAttribute("inert", "");
  await expect(page.locator(".app-shell > main")).toHaveAttribute("inert", "");

  const keep = dialog.getByRole("button", { name: "Keep setlist copies" });
  const update = dialog.getByRole("button", { name: "Update 1 copy" });
  await expect(keep).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(update).toBeFocused();
  // Tab from Update wraps back to Keep (trap); Shift+Tab from Keep wraps to Update.
  await page.keyboard.press("Tab");
  await expect(keep).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(update).toBeFocused();

  // Escape always keeps, even with Update focused.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  let snapshot = await fakeSnapshot(page);
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-a"),
      SONG.id,
    )?.capo,
  ).toBe("5");
  await expect(page.locator(".app-shell > header")).not.toHaveAttribute("inert", /./);
  await expect(
    page
      .locator("#song-list .song-item", { hasText: "Opener" })
      .getByRole("button", { name: "Edit Opener in the library" }),
  ).toBeFocused();

  // Enter while Keep is focused (no Tab) also keeps.
  await saveLibraryEdit(page, "Opener", async (editor) => {
    await labeledInput(editor, "Capo").fill("4");
  });
  await expect(dialog).toBeVisible();
  await expect(keep).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  snapshot = await fakeSnapshot(page);
  expect(librarySong(snapshot, SONG.id)?.capo).toBe("4");
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-a"),
      SONG.id,
    )?.capo,
  ).toBe("5");
});

test("F28 setlist→library: Update copies only changed fields, preserves artist identity", async ({
  page,
}) => {
  const other = makeSong({
    id: "song-other",
    title: "Closer",
    artist: "The Band",
    artist_id: ARTIST_A,
    capo: "1",
  });
  await openSeed(page, {
    artists: artists(),
    songs: [SONG, other],
    setlists: [
      makeSetlist({
        id: "set-a",
        title: "Alpha Gig",
        artist_id: ARTIST_A,
        items: [{ Song: { ...SONG } }],
      }),
    ],
  });
  await selectSetlist(page, "set-a");

  // Change capo (propagated field) and artist text (never propagated).
  await editItemField(page, 0, "Capo", "5");
  const row = page.locator("#item-list > .item-row").nth(0);
  await labeledInput(row, "Artist").fill("Someone Else");

  await page.locator("#save-setlist").click();
  const dialog = page.getByRole("dialog", { name: "Update the library song too?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".choice-dialog-body")).toContainText(
    "The library copy is different.",
  );
  await expect(dialog.locator(".choice-dialog-body")).toContainText("replaces its capo");
  await expect(
    dialog.getByRole("button", { name: "Keep library unchanged" }),
  ).toBeFocused();

  await dialog.getByRole("button", { name: "Update library" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#status")).toContainText(
    "Updated library “Opener”",
  );

  const snapshot = await fakeSnapshot(page);
  const updated = librarySong(snapshot, SONG.id);
  expect(updated).toMatchObject({
    capo: "5",
    key: "Em",
    tuning: "Drop D",
    bpm: 120,
    duration_secs: 240,
    notes: "library note",
    title: "Opener",
    artist: "The Band",
    artist_id: ARTIST_A,
  });
  expect(librarySong(snapshot, other.id)).toEqual(other);
  // The setlist snapshot keeps its own artist text; only the library song was gated.
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-a"),
      SONG.id,
    ),
  ).toMatchObject({ capo: "5", artist: "Someone Else" });
});

test("F28 setlist→library: Keep leaves the library song unchanged", async ({ page }) => {
  await openSeed(page, {
    artists: artists(),
    songs: [SONG],
    setlists: [
      makeSetlist({
        id: "set-a",
        title: "Alpha Gig",
        artist_id: ARTIST_A,
        items: [{ Song: { ...SONG } }],
      }),
    ],
  });
  await selectSetlist(page, "set-a");

  await editItemField(page, 0, "Key", "Am");
  await page.locator("#save-setlist").click();

  const dialog = page.getByRole("dialog", { name: "Update the library song too?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".choice-dialog-body")).toContainText("replaces its key");
  await dialog.getByRole("button", { name: "Keep library unchanged" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#status")).toContainText(
    "Kept library “Opener” unchanged.",
  );

  const snapshot = await fakeSnapshot(page);
  expect(librarySong(snapshot, SONG.id)).toEqual(SONG);
  // The setlist save itself already persisted the new key.
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-a"),
      SONG.id,
    )?.key,
  ).toBe("Am");
});

test("F28 no offer on field blur without save", async ({ page }) => {
  await openSeed(page, {
    artists: artists(),
    songs: [SONG],
    setlists: [
      makeSetlist({
        id: "set-a",
        title: "Alpha Gig",
        artist_id: ARTIST_A,
        items: [{ Song: { ...SONG } }],
      }),
    ],
  });
  await selectSetlist(page, "set-a");

  const capo = await editItemField(page, 0, "Capo", "9");
  await capo.blur();
  await expect(
    page.locator("#item-list > .item-row").first().locator(".item-sub"),
  ).toContainText("Capo 9");
  await expect(page.locator("#dirty-indicator")).toBeVisible();
  await expectNoChoiceDialog(page);

  const snapshot = await fakeSnapshot(page);
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-a"),
      SONG.id,
    )?.capo,
  ).toBe("2");
  expect(librarySong(snapshot, SONG.id)?.capo).toBe("2");
});

test("F28 no offer on Print (auto-save never propagates)", async ({ page }) => {
  await openSeed(page, {
    artists: artists(),
    songs: [SONG],
    setlists: [
      makeSetlist({
        id: "set-a",
        title: "Alpha Gig",
        artist_id: ARTIST_A,
        items: [{ Song: { ...SONG } }],
      }),
    ],
  });
  await selectSetlist(page, "set-a");
  await page.evaluate(() => {
    (window as any).__printCalls = 0;
    window.print = () => {
      (window as any).__printCalls += 1;
    };
  });

  await editItemField(page, 0, "Capo", "7");
  await page.locator("#print-setlist").click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__printCalls as number))
    .toBe(1);
  await expectNoChoiceDialog(page);

  const snapshot = await fakeSnapshot(page);
  // Print auto-saved the setlist, but the library copy was not offered/updated.
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-a"),
      SONG.id,
    )?.capo,
  ).toBe("7");
  expect(librarySong(snapshot, SONG.id)?.capo).toBe("2");
});

test("F28 no offer for a song added to the setlist but not yet saved", async ({ page }) => {
  const other = makeSong({
    id: "song-other",
    title: "Closer",
    artist: "The Band",
    artist_id: ARTIST_A,
    capo: "1",
    duration_secs: 180,
    key: "G",
  });
  await openSeed(page, {
    artists: artists(),
    songs: [SONG, other],
    setlists: [
      makeSetlist({
        id: "set-a",
        title: "Alpha Gig",
        artist_id: ARTIST_A,
        items: [{ Song: { ...SONG } }],
      }),
    ],
  });
  await selectSetlist(page, "set-a");

  await page
    .locator("#song-list .song-item", { hasText: "Closer" })
    .getByRole("button", { name: "Add Closer to the setlist" })
    .click();
  await expect(page.locator("#item-list .item-title")).toHaveText(["Opener", "Closer"]);
  await expect(page.locator("#dirty-indicator")).toBeVisible();
  await expectNoChoiceDialog(page);

  const snapshot = await fakeSnapshot(page);
  expect(
    snapshot.setlists.find((setlist) => setlist.id === "set-a")?.items,
  ).toHaveLength(1);
  expect(librarySong(snapshot, other.id)).toEqual(other);
});

test("F28 filed-only setlist→library: legacy, dangling and unfiled copies never offer", async ({
  page,
}) => {
  const legacy = makeSong({
    id: "song-legacy",
    title: "Legacy Tune",
    artist: "The Band",
    artist_id: null,
    key: "Em",
    capo: "1",
    duration_secs: 200,
  });
  const dangling = makeSong({
    id: "song-dangling",
    title: "Dangling Tune",
    artist: "Ghost Artist",
    artist_id: "artist-ghost",
    key: "Em",
    capo: "1",
    duration_secs: 200,
  });
  const unfiled = makeSong({
    id: "song-unfiled",
    title: "Loose Tune",
    artist: null,
    artist_id: null,
    key: "Em",
    capo: "1",
    duration_secs: 200,
  });
  await openSeed(page, {
    artists: artists(),
    songs: [legacy, dangling, unfiled],
    setlists: [
      makeSetlist({
        id: "set-a",
        title: "Alpha Gig",
        artist_id: ARTIST_A,
        items: [{ Song: { ...legacy } }, { Song: { ...dangling } }, { Song: { ...unfiled } }],
      }),
    ],
  });
  await selectSetlist(page, "set-a");

  await editItemField(page, 0, "Capo", "8");
  await editItemField(page, 1, "Capo", "9");
  await editItemField(page, 2, "Capo", "7");
  await page.locator("#save-setlist").click();
  await expect(page.locator("#status")).toContainText("Saved “Alpha Gig”");
  await expectNoChoiceDialog(page);

  const snapshot = await fakeSnapshot(page);
  // Library copies untouched; the setlist save persisted the gig edits.
  expect(librarySong(snapshot, legacy.id)).toEqual(legacy);
  expect(librarySong(snapshot, dangling.id)).toEqual(dangling);
  expect(librarySong(snapshot, unfiled.id)).toEqual(unfiled);
  const setA = snapshot.setlists.find((setlist) => setlist.id === "set-a");
  expect(itemSong(setA, legacy.id)?.capo).toBe("8");
  expect(itemSong(setA, dangling.id)?.capo).toBe("9");
  expect(itemSong(setA, unfiled.id)?.capo).toBe("7");
});

test("F28 library→setlist: moving the song to another artist offers nothing", async ({
  page,
}) => {
  const diverged: Song = { ...SONG, capo: "5" };
  await openSeed(page, {
    artists: artists(),
    songs: [SONG],
    setlists: [
      makeSetlist({
        id: "set-a",
        title: "Alpha Gig",
        artist_id: ARTIST_A,
        items: [{ Song: diverged }],
      }),
    ],
  });
  await selectSetlist(page, "set-a");

  await saveLibraryEdit(page, "Opener", async (editor) => {
    await labeledInput(editor, "Capo").fill("3");
    await editor.locator("select").selectOption(ARTIST_B);
  });
  await expect(page.locator("#status")).toContainText("Moved “Opener” to Guest Artist.");
  await expectNoChoiceDialog(page);

  const snapshot = await fakeSnapshot(page);
  expect(librarySong(snapshot, SONG.id)).toMatchObject({
    capo: "3",
    artist_id: ARTIST_B,
    artist: "Guest Artist",
  });
  expect(
    itemSong(
      snapshot.setlists.find((setlist) => setlist.id === "set-a"),
      SONG.id,
    )?.capo,
  ).toBe("5");
  await expect(
    page.locator("#song-list .song-item", { hasText: "Opener" }),
  ).toHaveCount(0);
});
