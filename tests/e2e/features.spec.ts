import { expect, test, type Page } from "@playwright/test";

import {
  cancelUnfiledAssignOffer,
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

const OPENER = makeSong({
  id: "song-opener",
  title: "Opener",
  artist: "The Band",
  artist_id: ARTIST_A,
  key: "Em",
  tuning: "Drop D",
  capo: "2",
  duration_secs: 240,
  bpm: 120,
});
const CLOSER = makeSong({
  id: "song-closer",
  title: "Closer",
  artist: "The Band",
  artist_id: ARTIST_A,
  duration_secs: 300,
  notes: "Count in",
});
const LONELY = makeSong({
  id: "song-lonely",
  title: "Lonely Tune",
  artist: "The Band",
  artist_id: ARTIST_A,
  capo: "4",
});
const LEGACY = makeSong({
  id: "song-legacy",
  title: "Legacy Tune",
  artist: "The Band",
  artist_id: null,
});

function baseSeed(): Seed {
  return {
    artists: [makeArtist(ARTIST_A, "The Band"), makeArtist(ARTIST_B, "Guest Artist")],
    songs: [OPENER, CLOSER, LONELY, LEGACY],
    setlists: [
      makeSetlist({
        id: "set-current",
        title: "Current Gig",
        artist_id: ARTIST_A,
        date: monthDate(0),
        venue: "Matrix",
        items: [
          { Song: OPENER },
          { Break: { duration_secs: 900, note: null, label: "Intermission" } },
          { Song: CLOSER },
        ],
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
        id: "set-undated",
        title: "Undated Gig",
        artist_id: ARTIST_A,
        date: null,
        items: [],
        updated_at: "2026-01-03T00:00:00.000Z",
      }),
      makeSetlist({
        id: "set-past",
        title: "Past Gig",
        artist_id: ARTIST_A,
        date: monthDate(-1),
        items: [],
        updated_at: "2026-01-02T00:00:00.000Z",
      }),
      makeSetlist({
        id: "set-guest",
        title: "Guest Set",
        artist_id: ARTIST_B,
        date: monthDate(3),
        items: [{ Song: OPENER }],
        updated_at: "2026-01-01T00:00:00.000Z",
      }),
      makeSetlist({
        id: "set-unfiled",
        title: "Loose Set",
        artist_id: null,
        date: null,
        items: [{ Song: OPENER }],
        updated_at: "2026-01-01T00:00:00.000Z",
      }),
    ],
  };
}

async function openWithBase(page: Page): Promise<void> {
  await openApp(page, baseSeed());
  await enterArtist(page, ARTIST_A);
}

test("#30 groups the picker by month and regroups date edits", async ({ page }) => {
  await openWithBase(page);
  await selectSetlist(page, "set-current");

  const groupValues = async (): Promise<string[][]> =>
    page.locator("#setlist-select optgroup").evaluateAll((groups) =>
      groups.map((group) =>
        Array.from(group.querySelectorAll("option")).map((option) => option.value),
      ),
    );
  const groupLabels = await page
    .locator("#setlist-select optgroup")
    .evaluateAll((groups) => groups.map((group) => group.getAttribute("label")));

  expect(await groupValues()).toEqual([
    ["set-current"],
    ["set-future"],
    ["set-undated"],
    ["set-past"],
  ]);
  expect(groupLabels.every((label) => Boolean(label?.trim()))).toBe(true);

  await page.locator("#setlist-date").fill(monthDate(2));
  await expect.poll(groupValues).toEqual([
    ["set-future"],
    ["set-current"],
    ["set-undated"],
    ["set-past"],
  ]);
  await expect(page.locator("#setlist-select")).toHaveValue("set-current");
});

test("#28 capo appears in search, editor rows, and stacked sheet cells", async ({
  page,
}) => {
  await openWithBase(page);

  const openerRow = page.locator("#song-list .song-item", { hasText: "Opener" });
  await expect(openerRow).toContainText("Capo 2");
  const lonelyRow = page.locator("#song-list .song-item", { hasText: "Lonely Tune" });
  await expect(lonelyRow).toContainText("Capo 4");

  await page.locator("#song-search").fill("capo 2");
  await expect(page.locator("#song-list .song-item")).toHaveCount(1);
  await expect(page.locator("#song-list .song-item")).toContainText("Opener");
  await page.locator("#song-search").fill("capo");
  await expect(page.locator("#song-list .song-item")).toHaveCount(2);
  await page.locator("#song-search").fill("");

  await selectSetlist(page, "set-current");
  await expect(page.locator("#setlist-sheet .col-tuning .tuning-line")).toHaveText([
    "Drop D",
    "Capo 2",
  ]);
  await page.locator("#sheet-option-tuning").uncheck();
  await expect(page.locator("#setlist-sheet .col-tuning")).toHaveCount(0);
  await page.locator("#sheet-option-tuning").check();
  await expect(page.locator("#setlist-sheet .col-tuning .tuning-line")).toHaveText([
    "Drop D",
    "Capo 2",
  ]);

  await lonelyRow.getByRole("button", { name: "Edit Lonely Tune in the library" }).click();
  const editor = page.locator("form.song-item-editor");
  const capoInput = editor
    .locator("label.item-field")
    .filter({ hasText: "Capo" })
    .locator("input");
  await expect(capoInput).toHaveValue("4");
  await capoInput.fill("3");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("#status")).toContainText("Updated “Lonely Tune” in the library.");
  await expect(lonelyRow).toContainText("Capo 3");
  expect((await fakeSnapshot(page)).songs.find((song) => song.id === LONELY.id)?.capo).toBe(
    "3",
  );
});

test("#29 reverse lookup shows cross-scope labels and guards adds", async ({ page }) => {
  await openWithBase(page);
  await selectSetlist(page, "set-current");

  const openerRow = page.locator("#song-list .song-item", { hasText: "Opener" });
  const historyButton = openerRow.locator(".song-history-button");
  await expect(historyButton).toHaveAccessibleName(/in 3 setlists/);
  await historyButton.click();

  const dialog = page.getByRole("dialog", { name: "Setlists containing “Opener”" });
  await expect(dialog).toBeVisible();
  const entries = dialog.locator(".dialog-choice-entry");
  await expect(entries).toHaveCount(3);
  await expect(entries.locator(".dialog-choice-title")).toHaveText([
    "Guest Set",
    "Current Gig",
    "Loose Set",
  ]);
  await expect(entries.nth(0)).toContainText("Guest Artist");
  await expect(entries.nth(1)).toContainText("Current");
  await expect(entries.nth(2)).toContainText("Unfiled");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(historyButton).toBeFocused();

  await historyButton.click();
  await page.locator(".dialog-choice-entry", { hasText: "Guest Set" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.locator("#setlist-title")).toHaveValue("Guest Set");
  await expect(page.locator("#setlist-select")).toHaveValue("set-guest");
  await expect(page.locator("#setlist-artist-filter")).toHaveValue(ARTIST_A);

  await openerRow.getByRole("button", { name: "Add Opener to the setlist" }).click();
  await expect(page.locator("#status")).toContainText(
    "This setlist is outside the active scope",
  );
  const guestSet = (await fakeSnapshot(page)).setlists.find(
    (setlist) => setlist.id === "set-guest",
  );
  expect(guestSet?.items).toHaveLength(1);

  const lonelyRow = page.locator("#song-list .song-item", { hasText: "Lonely Tune" });
  await expect(lonelyRow).toContainText("Not in any setlist");
  await expect(lonelyRow.locator(".song-history-button")).toHaveCount(0);
});

test("#32 templates and one-click New create ordinary drafts", async ({ page }) => {
  await openWithBase(page);

  await page.locator("#new-setlist-template").click();
  const dialog = page.getByRole("dialog", { name: "New setlist from template" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".dialog-choice-entry")).toHaveCount(3);
  await dialog.locator(".dialog-choice-entry", { hasText: "Two sets with an intermission" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.locator("#item-list .item-row")).toHaveCount(1);
  await expect(page.locator("#item-list .item-title")).toHaveText(["Intermission"]);
  await expect(page.locator("#dirty-indicator")).toBeVisible();
  await expect(page.locator("#setlist-sheet .break-label")).toHaveText(["Intermission"]);

  await page.locator("#save-setlist").click();
  await expect(page.locator("#status")).toContainText("Saved “Untitled setlist”");
  const afterSave = await fakeSnapshot(page);
  const created = afterSave.setlists.find((setlist) => setlist.title === "Untitled setlist");
  expect(created?.items).toEqual([
    { Break: { duration_secs: 900, note: null, label: "Intermission" } },
  ]);

  await page.locator("#new-setlist-template").click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.locator("#item-list .item-row")).toHaveCount(1);
  await expect(page.locator("#new-setlist-template")).toBeFocused();

  await page.locator("#new-setlist").click();
  await expect(page.locator("#item-list .item-row")).toHaveCount(0);
  await expect(page.locator("#empty-items")).toBeVisible();
  await expect(page.locator("#dirty-indicator")).toBeVisible();
});

test("#3 split keeps boundary breaks, suffixes titles, and guards cancel/rollback", async ({
  page,
}) => {
  await openWithBase(page);
  await selectSetlist(page, "set-current");

  // Cancel leaves dirty edits unsaved and returns focus to Split.
  await page.locator("#setlist-title").fill("Edited Title");
  await page.locator("#split-setlist").click();
  let dialog = page.getByRole("dialog", { name: "Split “Edited Title” after…" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".dialog-choice-title")).toHaveText([
    "After song 1: “Opener”",
    "After break: Intermission",
  ]);
  await expect(dialog.locator(".dialog-choice-meta")).toHaveText([
    "Keep first 1 item · move 2 items to the new setlist",
    "Keep first 2 items · move 1 item to the new setlist",
  ]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.locator("#setlist-title")).toHaveValue("Edited Title");
  await expect(page.locator("#dirty-indicator")).toBeVisible();
  await expect(page.locator("#split-setlist")).toBeFocused();
  expect((await fakeSnapshot(page)).setlists.find((s) => s.id === "set-current")?.title).toBe(
    "Current Gig",
  );

  // Save the edit, then split cleanly after the break.
  await page.locator("#setlist-title").fill("Current Gig");
  await page.locator("#save-setlist").click();
  await expect(page.locator("#status")).toContainText("Saved “Current Gig”");

  await page.locator("#split-setlist").click();
  dialog = page.getByRole("dialog", { name: "Split “Current Gig” after…" });
  await dialog.locator(".dialog-choice-entry", { hasText: "After break: Intermission" }).click();
  await expect(page.locator("#status")).toContainText(
    "Split “Current Gig” after break “Intermission” — second half saved as “Current Gig (split)”.",
  );
  await expect(page.locator("#setlist-title")).toHaveValue("Current Gig");
  await expect(page.locator("#item-list .item-row")).toHaveCount(2);

  let snapshot = await fakeSnapshot(page);
  const original = snapshot.setlists.find((setlist) => setlist.id === "set-current");
  expect(original?.items).toHaveLength(2);
  expect("Break" in (original?.items[1] ?? {})).toBe(true);
  const split = snapshot.setlists.find((setlist) => setlist.title === "Current Gig (split)");
  expect(split).toBeDefined();
  expect(split?.id).not.toBe("set-current");
  expect(split?.items).toHaveLength(1);
  expect(split?.items[0]).toMatchObject({ Song: { id: CLOSER.id } });
  expect(split?.venue).toBe("Matrix");
  expect(split?.date).toBe(monthDate(0));
  expect(split?.artist_id).toBe(ARTIST_A);
  expect(split?.page_mode).toBe("Single");
  await expect(page.locator("#setlist-select option", { hasText: "Current Gig (split)" })).toHaveCount(1);

  // Second split increments the suffix instead of stacking.
  await page.locator("#split-setlist").click();
  dialog = page.getByRole("dialog", { name: "Split “Current Gig” after…" });
  await dialog.locator(".dialog-choice-entry", { hasText: "After song 1" }).click();
  await expect(page.locator("#status")).toContainText("second half saved as “Current Gig (split 2)”.");
});

test("#3 split reports rollback and cleanup-failed orphans", async ({ page }) => {
  await openWithBase(page);
  await selectSetlist(page, "set-current");

  // Fail the first save: original untouched, clean rollback message.
  const beforeCalls = await page.evaluate(
    () => (window as any).__STAGESHEET_FAKE__.saveSetlistCalls(),
  );
  await page.evaluate(
    (call) => (window as any).__STAGESHEET_FAKE__.setFailSaveSetlistAt(call),
    beforeCalls + 1,
  );
  await page.locator("#split-setlist").click();
  let dialog = page.getByRole("dialog", { name: "Split “Current Gig” after…" });
  await dialog.locator(".dialog-choice-entry", { hasText: "After song 1" }).click();
  await expect(page.locator("#status")).toContainText(
    "Could not split setlist: disk full. No split changes were saved.",
  );
  const snapshot = await fakeSnapshot(page);

  // Fail the second save: new half removed, clean rollback message.
  const callsAfterFirstFailure = await page.evaluate(
    () => (window as any).__STAGESHEET_FAKE__.saveSetlistCalls(),
  );
  await page.evaluate(
    (call) => (window as any).__STAGESHEET_FAKE__.setFailSaveSetlistAt(call),
    callsAfterFirstFailure + 2,
  );
  await page.locator("#split-setlist").click();
  dialog = page.getByRole("dialog", { name: "Split “Current Gig” after…" });
  await dialog.locator(".dialog-choice-entry", { hasText: "After song 1" }).click();
  await expect(page.locator("#status")).toContainText(
    "Could not split setlist: disk full. No split changes were saved.",
  );
  expect((await fakeSnapshot(page)).setlists).toHaveLength(snapshot.setlists.length);

  // Cleanup fails too: orphan is added to the picker and named in the error.
  const callsBeforeOrphan = await page.evaluate(
    () => (window as any).__STAGESHEET_FAKE__.saveSetlistCalls(),
  );
  await page.evaluate((call) => {
    const fake = (window as any).__STAGESHEET_FAKE__;
    fake.setFailSaveSetlistAt(call);
    fake.setFailDeleteSetlist(true);
  }, callsBeforeOrphan + 2);
  await page.locator("#split-setlist").click();
  dialog = page.getByRole("dialog", { name: "Split “Current Gig” after…" });
  await dialog.locator(".dialog-choice-entry", { hasText: "After song 1" }).click();
  await expect(page.locator("#status")).toContainText(
    "The new half “Current Gig (split)” was saved — find it in its artist's setlist picker and delete it.",
  );
  await expect(
    page.locator("#setlist-select option", { hasText: "Current Gig (split)" }),
  ).toHaveCount(1);
});

test("#13 moves songs between artists and #18 shows the print-inert hint", async ({
  page,
}) => {
  await openWithBase(page);
  await selectSetlist(page, "set-current");

  const firstItem = page.locator("#item-list > .item-row").first();
  await firstItem.locator("summary").click();
  await expect(firstItem.locator(".item-details")).toContainText(
    "Not printed on the sheet — put on-paper notes in Comment.",
  );

  const openerRow = page.locator("#song-list .song-item", { hasText: "Opener" });
  await openerRow.getByRole("button", { name: "Edit Opener in the library" }).click();
  const editor = page.locator("form.song-item-editor");
  const artistSelect = editor.locator("select");
  await expect(artistSelect.locator("option")).toHaveText(["Guest Artist", "The Band"]);
  await artistSelect.selectOption(ARTIST_B);
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("#status")).toContainText("Moved “Opener” to Guest Artist.");
  let snapshot = await fakeSnapshot(page);
  expect(snapshot.songs.find((song) => song.id === OPENER.id)).toMatchObject({
    artist_id: ARTIST_B,
    artist: "Guest Artist",
  });
  await expect(openerRow).toHaveCount(0);
  expect(
    snapshot.setlists.find((setlist) => setlist.id === "set-current")?.items[0],
  ).toEqual({ Song: OPENER });

  // Legacy same-named row adopts the scope artist and reports Updated.
  const legacyRow = page.locator("#song-list .song-item", { hasText: "Legacy Tune" });
  await legacyRow.getByRole("button", { name: "Edit Legacy Tune in the library" }).click();
  const legacyEditor = page.locator("form.song-item-editor");
  await legacyEditor.locator('label.item-field').filter({ hasText: "BPM" }).locator("input").fill("111");
  await legacyEditor.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("#status")).toContainText("Updated “Legacy Tune” in the library.");
  snapshot = await fakeSnapshot(page);
  expect(snapshot.songs.find((song) => song.id === LEGACY.id)).toMatchObject({
    artist_id: ARTIST_A,
    artist: "The Band",
    bpm: 111,
  });

  await page.locator("#setlist-artist-filter").selectOption(ARTIST_B);
  await expect(page.locator("#song-list .song-item", { hasText: "Opener" })).toHaveCount(1);
});

test("#19 keeps logo refresh errors visible through later success statuses", async ({
  page,
}) => {
  const seed = baseSeed();
  seed.artists = [makeArtist(ARTIST_A, "The Band", "missing.png"), makeArtist(ARTIST_B, "Guest Artist")];
  seed.setlists = [
    makeSetlist({
      id: "set-logo",
      title: "Logo Gig",
      artist_id: ARTIST_A,
      items: [{ Song: OPENER }],
    }),
  ];
  await openApp(page, seed);
  await enterArtist(page, ARTIST_A);
  await expect(page.locator("#status")).toContainText("Could not load logo:");
  await expect(page.locator("#status")).toHaveAttribute("data-kind", "error");

  await page.locator("#save-setlist").click();
  const status = page.locator("#status");
  await expect(status).toContainText("Saved “Logo Gig”");
  await expect(status).toContainText("Could not load logo:");
  await expect(status).toHaveAttribute("data-kind", "error");

  await page.locator("#duplicate-setlist").click();
  await expect(status).toContainText("Duplicated “Logo Gig”");
  await expect(status).toContainText("Could not load logo:");
  await expect(status).toHaveAttribute("data-kind", "error");
});

test("#19 skips discard prompts for untouched blank drafts", async ({ page }) => {
  const seed: Seed = { artists: [makeArtist(ARTIST_A, "The Band"), makeArtist(ARTIST_B, "Guest Artist")] };
  await openApp(page, seed);
  await enterArtist(page, ARTIST_A);

  // Native dialogs must never fire (#41): confirms go through the custom
  // modal dialog, driven here like a user would.
  const nativeDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    nativeDialogs.push(dialog.message());
    await dialog.dismiss();
  });

  await expect(page.locator("#item-list .item-row")).toHaveCount(0);
  await expect(page.locator("#delete-setlist")).toHaveText("Discard");
  await page.locator("#delete-setlist").click();
  await expect(page.getByRole("dialog")).toBeHidden();
  expect(nativeDialogs).toEqual([]);

  await page.locator("#setlist-artist-filter").selectOption(ARTIST_B);
  await expect(page.locator("#setlist-artist-filter")).toHaveValue(ARTIST_B);
  await expect(page.getByRole("dialog")).toBeHidden();
  expect(nativeDialogs).toEqual([]);

  await page.locator("#setlist-title").fill("Edited draft");
  await page.locator("#setlist-artist-filter").selectOption(ARTIST_A);
  const dialog = page.getByRole("dialog", { name: "Discard changes?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".choice-dialog-body")).toHaveText(
    "Discard unsaved changes to this setlist?",
  );
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(dialog).toBeHidden();
  expect(nativeDialogs).toEqual([]);
  await expect(page.locator("#setlist-artist-filter")).toHaveValue(ARTIST_B);
  await expect(page.locator("#setlist-title")).toHaveValue("Edited draft");
});

test("#41 library song delete confirms through the custom dialog", async ({ page }) => {
  await openWithBase(page);

  const removeButton = page.getByRole("button", { name: "Remove Opener from the library" });
  await expect(removeButton).toBeVisible();

  await removeButton.click();
  const dialog = page.getByRole("dialog", { name: "Remove song?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".choice-dialog-body")).toHaveText(
    "Remove “Opener” from the library? Setlists keep their own copies.",
  );
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(dialog).toBeHidden();
  expect((await fakeSnapshot(page)).songs.map((song) => song.id)).toContain("song-opener");

  await removeButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Remove Opener from the library" })).toHaveCount(0);
  expect((await fakeSnapshot(page)).songs.map((song) => song.id)).not.toContain("song-opener");
});

test("#44 keyboard reorder/remove restores focus to the rebuilt row", async ({ page }) => {
  await openWithBase(page);
  await selectSetlist(page, "set-current");

  const rows = page.locator("#item-list > .item-row");
  await expect(rows.locator(".item-title")).toHaveText(["Opener", "Intermission", "Closer"]);

  // Move down by keyboard: focus follows the moved row's ↓ button.
  await rows.nth(0).locator('button[data-action="down"]').focus();
  await page.keyboard.press("Enter");
  await expect(rows.locator(".item-title")).toHaveText(["Intermission", "Opener", "Closer"]);
  await expect(rows.nth(1).locator('button[data-action="down"]')).toBeFocused();

  // Move to the last row: ↓ is disabled there, so focus falls back to ↑.
  await page.keyboard.press("Enter");
  await expect(rows.locator(".item-title")).toHaveText(["Intermission", "Closer", "Opener"]);
  await expect(rows.nth(2).locator('button[data-action="down"]')).toBeDisabled();
  await expect(rows.nth(2).locator('button[data-action="up"]')).toBeFocused();

  // Remove the last row: focus lands on the summary of the row before it.
  await rows.nth(2).locator('button[data-action="remove"]').focus();
  await page.keyboard.press("Enter");
  await expect(rows.locator(".item-title")).toHaveText(["Intermission", "Closer"]);
  await expect(rows.nth(1).locator("summary")).toBeFocused();

  // Remove the first row: focus lands on the summary of the row that took its place.
  await rows.nth(0).locator('button[data-action="remove"]').focus();
  await page.keyboard.press("Enter");
  await expect(rows.locator(".item-title")).toHaveText(["Closer"]);
  await expect(rows.nth(0).locator("summary")).toBeFocused();

  // Remove the only row: focus falls back to Add break, never <body>.
  await rows.nth(0).locator('button[data-action="remove"]').focus();
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(0);
  await expect(page.locator("#add-break")).toBeFocused();
});

test("#42 invalid item song duration gets aria-invalid until corrected", async ({ page }) => {
  await openWithBase(page);
  await selectSetlist(page, "set-current");

  const firstRow = page.locator("#item-list > .item-row").first();
  await firstRow.locator("summary").click();
  const duration = firstRow
    .locator("label.item-field")
    .filter({ hasText: "Duration" })
    .locator("input");
  await expect(duration).toHaveValue("4:00");
  await expect(duration).not.toHaveAttribute("aria-invalid", "true");

  await duration.fill("bogus");
  await duration.blur();
  await expect(duration).toHaveAttribute("aria-invalid", "true");
  await expect(duration).toHaveClass(/is-invalid/);
  await expect(page.locator("#status")).toContainText(
    "Use mm:ss (for example 4:30) for song durations.",
  );
  await expect(firstRow.locator(".item-sub")).toContainText("4:00");

  await duration.fill("3:00");
  await duration.blur();
  expect(await duration.getAttribute("aria-invalid")).toBeNull();
  await expect(duration).not.toHaveClass(/is-invalid/);
  await expect(firstRow.locator(".item-sub")).toContainText("3:00");
});

test("#45 errors announce assertively, repeats re-announce, dirty and scope status", async ({
  page,
}) => {
  await openWithBase(page);

  const status = page.locator("#status");
  const statusAlert = page.locator("#status-alert");
  const dirtyBadge = page.locator("#dirty-indicator");
  await expect(status).toHaveAttribute("role", "status");
  await expect(status).toHaveAttribute("aria-live", "polite");
  await expect(statusAlert).toHaveAttribute("role", "alert");
  await expect(statusAlert).toHaveAttribute("aria-live", "assertive");
  await expect(dirtyBadge).toHaveAttribute("role", "status");
  await expect(dirtyBadge).toHaveAttribute("aria-live", "polite");

  // Editing marks dirty: the badge is the (only) polite announcement.
  await page.locator("#setlist-title").fill("");
  await expect(dirtyBadge).toBeVisible();
  await expect(dirtyBadge).toHaveText("Unsaved changes");

  // Saving with no title errors: visible copy stays, AT gets the assertive one.
  await page.locator("#save-setlist").click();
  await expect(status).toContainText("Give the setlist a title before saving.");
  await expect(status).toBeVisible();
  await expect(status).toHaveAttribute("data-kind", "error");
  await expect(status).toHaveAttribute("aria-hidden", "true");
  await expect(statusAlert).toContainText("Give the setlist a title before saving.");

  // An identical repeat clears then re-sets the assertive region (the
  // mutation sequence screen readers re-announce from).
  await page.evaluate(() => {
    const el = document.getElementById("status-alert");
    const seen: string[] = [el?.textContent ?? ""];
    (window as any).__statusSeen = seen;
    if (el) {
      new MutationObserver(() => seen.push(el.textContent)).observe(el, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
  });
  await page.locator("#save-setlist").click();
  await expect
    .poll(() => page.evaluate(() => ((window as any).__statusSeen as string[]).join("|")))
    .toContain("||");

  // A success returns to the polite region and empties the assertive one.
  await page.locator("#setlist-title").fill("Current Gig");
  await page.locator("#save-setlist").click();
  await expect(status).toContainText("Saved “Current Gig”");
  await expect(status).toHaveAttribute("data-kind", "success");
  await expect(status).not.toHaveAttribute("aria-hidden", /./);
  await expect(statusAlert).toBeEmpty();

  // Successful scope switches name the new scope; Unfiled names itself.
  await page.locator("#setlist-artist-filter").selectOption(ARTIST_B);
  await expect(status).toContainText("Switched to Guest Artist scope.");
  await expect(status).toHaveAttribute("data-kind", "success");
  await expect(statusAlert).toBeEmpty();
  // Entering Guest Artist offers the unfiled assignment through the custom
  // dialog (#41); decline it so the next switch is not inert-blocked.
  await cancelUnfiledAssignOffer(page);

  await page.locator("#setlist-artist-filter").selectOption("__unfiled__");
  await expect(status).toContainText("Switched to Unfiled scope.");
  await expect(status).toHaveAttribute("data-kind", "success");
});
