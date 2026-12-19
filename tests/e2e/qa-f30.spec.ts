/**
 * Feature 30 desktop-QA-as-E2E gates (#2): artist-logo Keep/Follow propagation
 * and Reset to artist logo, driven through the real landing Edit flow against
 * the in-memory fake (`support.ts`). The fake's deterministic `import_logo`
 * (`imported-N.png`, bytes stored) and referenced-aware `remove_logo` make the
 * change case and the old-file retention assertions possible here; the real
 * Tauri file/dialog behaviour stays manual desktop QA.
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
const OLD_LOGO = "old-logo.png";
const OWN_LOGO = "own-logo.png";
const ARTIST_LOGO = "artist-logo.png";
const NEW_LOGO = "new-logo.png";
const PENDING_KEY = "stagesheet.pendingLogoPin";

// Solid 8x8 PNGs (same dimensions, so sheet layout/scale is identical).
const RED_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC";
const BLUE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEElEQVR4nGNgYPiPAw0pCQCpcD/BFMrqcwAAAABJRU5ErkJggg==";
const GREEN_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEElEQVR4nGNgOMGAHQ0tCQCJ5TIBafw8vQAAAABJRU5ErkJggg==";

const pngBytes = (base64: string): number[] => Array.from(Buffer.from(base64, "base64"));

const OPENER = makeSong({
  id: "song-opener",
  title: "Opener",
  artist: "The Band",
  artist_id: ARTIST_A,
  duration_secs: 240,
});

/**
 * Two followers of artist A (no own logo, non-default geometry so the Feature
 * 29 startup migration never writes), one own-logo setlist of A, and one
 * guest setlist: only the two followers may ever be counted or written.
 */
function followerSeed(overrides: Partial<Seed> = {}): Seed {
  return {
    artists: [makeArtist(ARTIST_A, "The Band", OLD_LOGO), makeArtist(ARTIST_B, "Guest Artist")],
    songs: [OPENER],
    setlists: [
      makeSetlist({
        id: "set-current",
        title: "Current Gig",
        artist_id: ARTIST_A,
        date: monthDate(0),
        items: [{ Song: OPENER }],
        logo: { file_name: null, width_mm: 55, alignment: "Right" },
      }),
      makeSetlist({
        id: "set-future",
        title: "Future Gig",
        artist_id: ARTIST_A,
        date: monthDate(1),
        items: [{ Song: OPENER }],
        logo: { file_name: null, width_mm: 60, alignment: "Left" },
      }),
      makeSetlist({
        id: "set-own",
        title: "Own Logo Gig",
        artist_id: ARTIST_A,
        date: monthDate(2),
        items: [{ Song: OPENER }],
        logo: { file_name: OWN_LOGO, width_mm: 35, alignment: "Center" },
      }),
      makeSetlist({
        id: "set-guest",
        title: "Guest Set",
        artist_id: ARTIST_B,
        date: monthDate(3),
        items: [{ Song: OPENER }],
        logo: { file_name: null, width_mm: 40, alignment: "Center" },
      }),
    ],
    logoFiles: { [OLD_LOGO]: pngBytes(RED_PNG), [OWN_LOGO]: pngBytes(GREEN_PNG) },
    ...overrides,
  };
}

async function saveSetlistCalls(page: Page): Promise<number> {
  return page.evaluate(() => (window as any).__STAGESHEET_FAKE__.saveSetlistCalls());
}

async function removedLogos(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).__STAGESHEET_FAKE__.removedLogos());
}

async function logoFileNames(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).__STAGESHEET_FAKE__.logoFileNames());
}

async function pendingPins(page: Page): Promise<Array<Record<string, unknown>> | null> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as Array<Record<string, unknown>>);
  }, PENDING_KEY);
}

async function snapshotSetlist(page: Page, id: string) {
  return (await fakeSnapshot(page)).setlists.find((setlist) => setlist.id === id);
}

/** Reopens the landing page from the workspace without leaving the scope. */
async function openLanding(page: Page): Promise<void> {
  await page.locator("#setlist-artist-filter").selectOption("__landing__");
  await expect(page.locator("#landing-overlay")).toBeVisible();
}

/** Returns from a reopened landing to the workspace, keeping any dirty draft. */
async function backToWorkspace(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Back to workspace" }).click();
  await expect(page.locator("#landing-overlay")).toBeHidden();
}

async function startArtistEdit(page: Page): Promise<void> {
  await page
    .locator(`.landing-row[data-artist-id="${ARTIST_A}"] [data-landing-edit]`)
    .click();
  await expect(page.locator("form[data-artist-edit]")).toBeVisible();
}

async function importReplacement(page: Page): Promise<void> {
  await page.locator("#artist-edit-logo-file").setInputFiles({
    name: "replacement.png",
    mimeType: "image/png",
    buffer: Buffer.from(BLUE_PNG, "base64"),
  });
  await expect(page.locator("#status")).toContainText("Artist logo imported.");
}

async function saveArtistEdit(page: Page): Promise<void> {
  await page.locator("form[data-artist-edit] button[type='submit']").click();
}

async function expectKeepDialog(page: Page, count: number) {
  const label = count === 1 ? "1 setlist" : `${count} setlists`;
  const dialog = page.getByRole("dialog", { name: `Keep the old logo on ${label}?` });
  await expect(dialog).toBeVisible();
  const keep = dialog.getByRole("button", { name: `Keep old image on ${label}` });
  await expect(keep).toBeFocused();
  return { dialog, keep };
}

/** Rendered sheet-logo width in px (bounding box), after the image decoded. */
async function sheetLogoWidth(page: Page): Promise<number> {
  const image = page.locator("#setlist-sheet img.sheet-logo");
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
  const box = await image.boundingBox();
  if (!box) throw new Error("sheet logo has no bounding box");
  return box.width;
}

test("#2 F30 Follow on logo change writes zero setlists and followers resolve the new image", async ({
  page,
}) => {
  await openApp(page, followerSeed());
  await startArtistEdit(page);
  await importReplacement(page);

  const callsBefore = await saveSetlistCalls(page);
  await saveArtistEdit(page);

  const { dialog } = await expectKeepDialog(page, 2);
  await expect(dialog.locator(".choice-dialog-body")).toContainText("Current Gig");
  await expect(dialog.locator(".choice-dialog-body")).toContainText("Future Gig");
  await expect(dialog.locator(".choice-dialog-body")).toContainText("new logo");
  await dialog.getByRole("button", { name: "Use new logo" }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator("#status")).toContainText(
    "Updated the logo for “The Band”. 2 setlists now show the new logo.",
  );
  expect(await saveSetlistCalls(page)).toBe(callsBefore);

  const snapshot = await fakeSnapshot(page);
  expect(snapshot.artists.find((artist) => artist.id === ARTIST_A)?.logo.file_name).toBe(
    "imported-1.png",
  );
  expect(snapshot.setlists.find((s) => s.id === "set-current")?.logo.file_name).toBeNull();
  expect(snapshot.setlists.find((s) => s.id === "set-future")?.logo.file_name).toBeNull();
  expect(snapshot.setlists.find((s) => s.id === "set-own")?.logo.file_name).toBe(OWN_LOGO);
  expect(snapshot.setlists.find((s) => s.id === "set-guest")?.logo.file_name).toBeNull();
  // Follow deletes the old image once nothing references it.
  expect(await removedLogos(page)).toContain(OLD_LOGO);
  expect(await logoFileNames(page)).not.toContain(OLD_LOGO);
  expect(await pendingPins(page)).toBeNull();

  // Followers resolve the new artist image automatically in the workspace.
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-current");
  await expect(page.locator("#logo-showing")).toContainText(
    "“The Band” logo (from the artist)",
  );
  await expect
    .poll(() => page.locator("#setlist-sheet img.sheet-logo").evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
});

test("#2 F30 Keep on logo change pins the old file per follower and preserves display pixels", async ({
  page,
}) => {
  await openApp(page, followerSeed());
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-current");
  await expect(page.locator("#logo-showing")).toContainText("logo (from the artist)");
  const widthBefore = await sheetLogoWidth(page);

  // Reopen the landing without leaving the (clean) scope, then change the logo.
  await openLanding(page);
  await startArtistEdit(page);
  await importReplacement(page);
  const callsBefore = await saveSetlistCalls(page);
  await saveArtistEdit(page);

  const { dialog, keep } = await expectKeepDialog(page, 2);
  await keep.click();
  await expect(dialog).toBeHidden();

  await expect(page.locator("#status")).toContainText(
    "Kept the old image on 2 setlists as their own logo. “The Band” uses the new logo.",
  );
  expect(await saveSetlistCalls(page)).toBe(callsBefore + 2);

  const snapshot = await fakeSnapshot(page);
  expect(snapshot.artists.find((artist) => artist.id === ARTIST_A)?.logo.file_name).toBe(
    "imported-1.png",
  );
  // Includes the clean current setlist; each follower keeps its own geometry.
  expect(snapshot.setlists.find((s) => s.id === "set-current")?.logo).toEqual({
    file_name: OLD_LOGO,
    width_mm: 55,
    alignment: "Right",
  });
  expect(snapshot.setlists.find((s) => s.id === "set-future")?.logo).toEqual({
    file_name: OLD_LOGO,
    width_mm: 60,
    alignment: "Left",
  });
  expect(snapshot.setlists.find((s) => s.id === "set-own")?.logo.file_name).toBe(OWN_LOGO);
  expect(snapshot.setlists.find((s) => s.id === "set-guest")?.logo.file_name).toBeNull();
  expect(await pendingPins(page)).toBeNull();

  await backToWorkspace(page);
  await selectSetlist(page, "set-current");
  await expect(page.locator("#logo-showing")).toContainText(
    "Setlist logo — size applies to this setlist only.",
  );
  await expect(page.locator("#logo-width-value")).toHaveText("55 mm");
  const widthAfter = await sheetLogoWidth(page);
  expect(Math.abs(widthAfter - widthBefore)).toBeLessThanOrEqual(1);
});

test("#2 F30 partial Keep failure retains the old file, stores a retry, and Edit re-offers", async ({
  page,
}) => {
  const seed = followerSeed();
  seed.setlists = [
    ...(seed.setlists ?? []),
    makeSetlist({
      id: "set-undated",
      title: "Undated Gig",
      artist_id: ARTIST_A,
      date: null,
      items: [],
      logo: { file_name: null, width_mm: 50, alignment: "Right" },
    }),
  ];
  await openApp(page, seed);
  await startArtistEdit(page);
  await importReplacement(page);

  const callsBefore = await saveSetlistCalls(page);
  await page.evaluate(
    (call) => (window as any).__STAGESHEET_FAKE__.setFailSaveSetlistAt(call),
    callsBefore + 2,
  );
  await saveArtistEdit(page);

  const { dialog, keep } = await expectKeepDialog(page, 3);
  await keep.click();
  await expect(dialog).toBeHidden();

  const snapshot = await fakeSnapshot(page);
  const followers = snapshot.setlists.filter((s) =>
    ["set-current", "set-future", "set-undated"].includes(s.id),
  );
  const pinned = followers.filter((s) => s.logo.file_name === OLD_LOGO);
  const unpinned = followers.filter((s) => s.logo.file_name === null);
  expect(pinned).toHaveLength(2);
  expect(unpinned).toHaveLength(1);
  expect(await saveSetlistCalls(page)).toBe(callsBefore + 3);

  const status = page.locator("#status");
  await expect(status).toContainText(`“${unpinned[0]?.title}” failed: disk full`);
  await expect(status).toContainText("The old image is kept — open Edit to retry the choice.");
  await expect(status).toHaveAttribute("data-kind", "error");

  // The old file survives the partial failure, bytes and all, with a retry record.
  expect(await removedLogos(page)).not.toContain(OLD_LOGO);
  expect(await logoFileNames(page)).toContain(OLD_LOGO);
  const pending = await pendingPins(page);
  expect(pending).toHaveLength(1);
  expect(pending?.[0]).toMatchObject({ artistId: ARTIST_A, oldFileName: OLD_LOGO });
  expect(new Set(pending?.[0]?.targetIds as string[])).toEqual(
    new Set(["set-current", "set-future", "set-undated"]),
  );

  // Reopening Edit re-offers the choice for the one follower still following.
  await page.evaluate(
    () => (window as any).__STAGESHEET_FAKE__.setFailSaveSetlistAt(null),
  );
  await startArtistEdit(page);
  const retry = await expectKeepDialog(page, 1);
  await retry.keep.click();
  await expect(retry.dialog).toBeHidden();

  await expect(status).toContainText(
    "Kept the old image on 1 setlist as its own logo. “The Band” uses the new logo.",
  );
  const after = await fakeSnapshot(page);
  for (const id of ["set-current", "set-future", "set-undated"]) {
    expect(after.setlists.find((s) => s.id === id)?.logo.file_name).toBe(OLD_LOGO);
  }
  expect(await saveSetlistCalls(page)).toBe(callsBefore + 4);
  expect(await pendingPins(page)).toBeNull();
  // The successful batch references the old file as own logos, so it stays.
  expect(await removedLogos(page)).not.toContain(OLD_LOGO);
  expect(await logoFileNames(page)).toContain(OLD_LOGO);
});

test("#2 F30 removal Follow leaves followers without a logo", async ({ page }) => {
  await openApp(page, followerSeed());
  await startArtistEdit(page);
  await page.locator("[data-artist-edit-remove-logo]").click();
  await expect(page.locator("#status")).toContainText("Artist logo removed — save to apply.");

  const callsBefore = await saveSetlistCalls(page);
  await saveArtistEdit(page);

  const { dialog } = await expectKeepDialog(page, 2);
  await expect(dialog.locator(".choice-dialog-body")).toContainText("No logo yet");
  await dialog.getByRole("button", { name: "Leave them without a logo" }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator("#status")).toContainText(
    "Removed the logo for “The Band”. 2 setlists now show “No logo yet”.",
  );
  expect(await saveSetlistCalls(page)).toBe(callsBefore);

  const snapshot = await fakeSnapshot(page);
  expect(snapshot.artists.find((artist) => artist.id === ARTIST_A)?.logo.file_name).toBeNull();
  expect(snapshot.setlists.find((s) => s.id === "set-current")?.logo.file_name).toBeNull();
  expect(snapshot.setlists.find((s) => s.id === "set-future")?.logo.file_name).toBeNull();
  expect(await removedLogos(page)).toContain(OLD_LOGO);
  expect(await logoFileNames(page)).not.toContain(OLD_LOGO);

  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-current");
  await expect(page.locator("#setlist-sheet img.sheet-logo")).toHaveCount(0);
  await expect(page.locator("#setlist-sheet .sheet-logo-placeholder")).toHaveCount(0);
  await expect(page.locator("#logo-showing")).toContainText("No logo yet");
});

test("#2 F30 dirty current is pinned in its draft only until a manual Save", async ({ page }) => {
  await openApp(page, followerSeed());
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-current");
  await page.locator("#setlist-title").fill("Draft Title");
  await expect(page.locator("#dirty-indicator")).toBeVisible();

  await openLanding(page);
  await startArtistEdit(page);
  await importReplacement(page);
  const callsBefore = await saveSetlistCalls(page);
  await saveArtistEdit(page);

  const { dialog, keep } = await expectKeepDialog(page, 2);
  await keep.click();
  await expect(dialog).toBeHidden();

  await expect(page.locator("#status")).toContainText(
    "Kept the old image on 1 setlist as its own logo.",
  );
  await expect(page.locator("#status")).toContainText("save that setlist to apply it");
  // Only the clean follower was written; the dirty draft was never auto-saved.
  expect(await saveSetlistCalls(page)).toBe(callsBefore + 1);
  expect((await snapshotSetlist(page, "set-current"))?.title).toBe("Current Gig");
  expect((await snapshotSetlist(page, "set-current"))?.logo.file_name).toBeNull();
  expect((await snapshotSetlist(page, "set-future"))?.logo.file_name).toBe(OLD_LOGO);
  // A draft pin retains the old image and stores the Edit retry.
  const pending = await pendingPins(page);
  expect(pending?.[0]).toMatchObject({ artistId: ARTIST_A, oldFileName: OLD_LOGO });

  await backToWorkspace(page);
  // The draft title is untouched by the pin and still unsaved.
  await expect(page.locator("#setlist-title")).toHaveValue("Draft Title");
  await expect(page.locator("#dirty-indicator")).toBeVisible();
  await expect(page.locator("#logo-showing")).toContainText(
    "Setlist logo — size applies to this setlist only.",
  );
  await expect
    .poll(() => page.locator("#setlist-sheet img.sheet-logo").evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);

  await page.locator("#save-setlist").click();
  await expect(page.locator("#status")).toContainText("Saved “Draft Title”");
  const saved = await snapshotSetlist(page, "set-current");
  expect(saved?.title).toBe("Draft Title");
  expect(saved?.logo).toEqual({ file_name: OLD_LOGO, width_mm: 55, alignment: "Right" });
});

test("#2 F30 persisted retry is re-offered after a restart (reload)", async ({ page }) => {
  // Post-change DB: the artist already points at the new image and both
  // followers still follow it. `page.reload()` reseeds the fake from this
  // same seed (addInitScript replay) while localStorage survives, which is
  // exactly the restart shape the persisted record must survive.
  const seed = followerSeed({
    artists: [makeArtist(ARTIST_A, "The Band", NEW_LOGO), makeArtist(ARTIST_B, "Guest Artist")],
    logoFiles: {
      [OLD_LOGO]: pngBytes(RED_PNG),
      [NEW_LOGO]: pngBytes(BLUE_PNG),
      [OWN_LOGO]: pngBytes(GREEN_PNG),
    },
  });
  await openApp(page, seed);
  await page.evaluate((key) => {
    window.localStorage.setItem(
      key,
      JSON.stringify([
        {
          artistId: "artist-a",
          oldFileName: "old-logo.png",
          targetIds: ["set-current", "set-future"],
        },
      ]),
    );
  }, PENDING_KEY);

  await page.reload();
  await expect(page.locator("#setlist-sheet")).toBeVisible();
  await expect(page.locator("#landing-overlay")).toBeVisible();

  await startArtistEdit(page);
  const { dialog, keep } = await expectKeepDialog(page, 2);
  await keep.click();
  await expect(dialog).toBeHidden();

  await expect(page.locator("#status")).toContainText(
    "Kept the old image on 2 setlists as their own logo. “The Band” uses the new logo.",
  );
  const snapshot = await fakeSnapshot(page);
  expect(snapshot.artists.find((artist) => artist.id === ARTIST_A)?.logo.file_name).toBe(
    NEW_LOGO,
  );
  expect(snapshot.setlists.find((s) => s.id === "set-current")?.logo.file_name).toBe(OLD_LOGO);
  expect(snapshot.setlists.find((s) => s.id === "set-future")?.logo.file_name).toBe(OLD_LOGO);
  expect(await pendingPins(page)).toBeNull();
});

test("#2 F30 Reset to artist logo clears only the draft own file and keeps geometry", async ({
  page,
}) => {
  const seed = followerSeed({
    artists: [
      makeArtist(ARTIST_A, "The Band", ARTIST_LOGO),
      makeArtist(ARTIST_B, "Guest Artist"),
    ],
    logoFiles: { [ARTIST_LOGO]: pngBytes(GREEN_PNG), [OWN_LOGO]: pngBytes(RED_PNG) },
  });
  await openApp(page, seed);
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-own");
  await expect(page.locator("#logo-showing")).toContainText(
    "Setlist logo — size applies to this setlist only.",
  );
  const reset = page.locator("#logo-reset");
  await expect(reset).toBeEnabled();
  const widthBefore = await sheetLogoWidth(page);

  await reset.click();
  await expect(page.locator("#status")).toContainText("Artist logo restored — save to apply.");
  await expect(reset).toBeDisabled();
  await expect(page.locator("#logo-file")).toBeFocused();
  await expect(page.locator("#logo-width-value")).toHaveText("35 mm");
  await expect(page.locator('input[name="logo-alignment"][value="Center"]')).toBeChecked();
  await expect(page.locator("#logo-showing")).toContainText(
    "“The Band” logo (from the artist) — size applies to this setlist only.",
  );
  await expect(page.locator("#dirty-indicator")).toBeVisible();
  const widthAfter = await sheetLogoWidth(page);
  expect(Math.abs(widthAfter - widthBefore)).toBeLessThanOrEqual(1);

  // Draft only: the saved record still owns its file until Save.
  expect((await snapshotSetlist(page, "set-own"))?.logo).toEqual({
    file_name: OWN_LOGO,
    width_mm: 35,
    alignment: "Center",
  });

  await page.locator("#save-setlist").click();
  await expect(page.locator("#status")).toContainText("Saved “Own Logo Gig”");
  expect((await snapshotSetlist(page, "set-own"))?.logo).toEqual({
    file_name: null,
    width_mm: 35,
    alignment: "Center",
  });
  await expect(reset).toBeDisabled();
});
