/**
 * Desktop-QA-as-E2E for Feature 27 (logo lifecycle) + issue #19 remnants +
 * split extras (#3), mapped to issue #2's F27 gates 1-6:
 *
 * 1. Create-with-logo -> enter scope shows the artist image at the setlist's
 *    own geometry, no placeholder after entry (plus #19 landing thumbnail).
 * 2. Own-logo removal falls back to the artist image at the same geometry.
 * 3. Width/alignment edits save and survive a re-select.
 * 4-5. Showing-line / placeholder copy for own, artist, and no-logo cases.
 * 6. Backup round trip with logos: NOT covered here. Restore drives the
 *    native dialog plugin and reads an arbitrary backup path through the fs
 *    plugin, neither of which the in-memory fake implements; the envelope
 *    logic is covered by the Vitest units. Do not fake it here.
 *
 * Real Tauri GUI / WebKitGTK behaviour (native file dialog, print, paper)
 * remains desktop QA; this lane verifies the same frontend flows in
 * Chromium through the fake IPC harness in support.ts.
 */

import { expect, test, type Page } from "@playwright/test";
import { deflateSync } from "node:zlib";

import {
  cancelUnfiledAssignOffer,
  enterArtist,
  fakeSnapshot,
  makeArtist,
  makeSetlist,
  makeSong,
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
  duration_secs: 240,
});
const CLOSER = makeSong({
  id: "song-closer",
  title: "Closer",
  artist: "The Band",
  artist_id: ARTIST_A,
  duration_secs: 300,
});

// --- Tiny valid 1x1 RGB PNGs (distinct colours prove which file is shown) ---

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function pngBytes(red: number, green: number, blue: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  const idat = deflateSync(Buffer.from([0, red, green, blue]));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const RED_PNG = pngBytes(255, 0, 0);
const GREEN_PNG = pngBytes(0, 200, 0);

function sheetLogo(page: Page) {
  return page.locator("#setlist-sheet img.sheet-logo");
}

async function sheetLogoPixel(page: Page): Promise<number[]> {
  return sheetLogo(page).evaluate((img) => {
    const image = img as HTMLImageElement;
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2d context");
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  });
}

async function expectSheetLogo(
  page: Page,
  widthMm: string,
  pixel?: number[],
): Promise<string> {
  const logo = sheetLogo(page);
  await expect(logo).toBeVisible();
  await expect(logo).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(() => logo.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await expect
    .poll(() => logo.evaluate((img) => (img as HTMLElement).style.width))
    .toBe(widthMm);
  await expect(page.locator("#setlist-sheet .sheet-logo-placeholder")).toHaveCount(0);
  if (pixel) await expect.poll(() => sheetLogoPixel(page)).toEqual(pixel);
  return (await logo.getAttribute("src")) ?? "";
}

test("F27 gate 1+#19: create artist with logo, enter scope, sheet shows it at 40mm, landing thumb warmed", async ({
  page,
}) => {
  await openApp(page, {});

  await page.locator("#landing-name").fill("New Band");
  await page.locator("#landing-logo-file").setInputFiles({
    name: "band.png",
    mimeType: "image/png",
    buffer: GREEN_PNG,
  });
  await expect(page.locator("#status")).toContainText("Artist logo imported.");
  const preview = page.locator(".landing-logo-preview img");
  await expect(preview).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(() => preview.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);

  await page.getByRole("button", { name: "Create artist" }).click();
  await expect(page.locator("#landing-overlay")).toBeHidden();

  // The blank pre-assigned draft resolves to the artist image at the
  // setlist's own (default) geometry, with no placeholder left behind.
  await expectSheetLogo(page, "40mm", [0, 200, 0, 255]);
  await expect(page.locator("#logo-showing")).toHaveText(
    "“New Band” logo (from the artist) — size applies to this setlist only.",
  );
  const snapshot = await fakeSnapshot(page);
  expect(snapshot.artists.find((artist) => artist.name === "New Band")?.logo.file_name).toBe(
    "imported-1.png",
  );

  // #19: the warmed thumbnail paints on the reopened landing card.
  await page.locator("#setlist-artist-filter").selectOption("__landing__");
  await expect(page.locator("#landing-overlay")).toBeVisible();
  const thumb = page
    .locator(".landing-row", { hasText: "New Band" })
    .locator("img.artist-thumb-img");
  await expect(thumb).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(() => thumb.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
});

test("F27 gate 2: removing the own logo falls back to the artist image at the same geometry", async ({
  page,
}) => {
  const seed: Seed = {
    artists: [makeArtist(ARTIST_A, "The Band", "artist-logo.png")],
    songs: [OPENER],
    setlists: [
      makeSetlist({
        id: "set-own",
        title: "Own Logo Gig",
        artist_id: ARTIST_A,
        items: [{ Song: OPENER }],
        logo: { file_name: "own-logo.png", width_mm: 55, alignment: "Center" },
      }),
    ],
    logoFiles: {
      "artist-logo.png": Array.from(GREEN_PNG),
      "own-logo.png": Array.from(RED_PNG),
    },
  };
  await openApp(page, seed);
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-own");

  const ownSrc = await expectSheetLogo(page, "55mm", [255, 0, 0, 255]);
  await expect(page.locator("#logo-showing")).toHaveText(
    "Setlist logo — size applies to this setlist only.",
  );

  await page.locator("#logo-remove").click();
  await expect(page.locator("#status")).toContainText("Logo removed — save to apply.");

  // Draft-only until Save: the sheet now shows the artist file (green, new
  // blob) at the unchanged 55mm, while the saved record still owns its logo.
  const artistSrc = await expectSheetLogo(page, "55mm", [0, 200, 0, 255]);
  expect(artistSrc).not.toBe(ownSrc);
  await expect(page.locator("#logo-showing")).toHaveText(
    "“The Band” logo (from the artist) — size applies to this setlist only.",
  );
  expect(
    (await fakeSnapshot(page)).setlists.find((setlist) => setlist.id === "set-own")?.logo
      .file_name,
  ).toBe("own-logo.png");

  await page.locator("#save-setlist").click();
  await expect(page.locator("#status")).toContainText("Saved “Own Logo Gig”");
  expect(
    (await fakeSnapshot(page)).setlists.find((setlist) => setlist.id === "set-own")?.logo,
  ).toEqual({ file_name: null, width_mm: 55, alignment: "Center" });
});

test("F27 gate 3: width/alignment edits persist and reflect on re-select", async ({
  page,
}) => {
  const seed: Seed = {
    artists: [makeArtist(ARTIST_A, "The Band", "artist-logo.png")],
    songs: [OPENER],
    setlists: [
      makeSetlist({
        id: "set-main",
        title: "Main Gig",
        artist_id: ARTIST_A,
        items: [{ Song: OPENER }],
      }),
      makeSetlist({
        id: "set-other",
        title: "Other Gig",
        artist_id: ARTIST_A,
        items: [{ Song: OPENER }],
      }),
    ],
    logoFiles: { "artist-logo.png": Array.from(GREEN_PNG) },
  };
  await openApp(page, seed);
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-main");

  const width = page.locator("#logo-width");
  await expect(width).toHaveValue("40");
  await expect(page.locator("#logo-width-value")).toHaveText("40 mm");
  await expect(page.locator('input[name="logo-alignment"][value="Center"]')).toBeChecked();

  await width.evaluate((input) => {
    const el = input as HTMLInputElement;
    el.value = "62";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#logo-width-value")).toHaveText("62 mm");
  await page.locator('input[name="logo-alignment"][value="Right"]').check({ force: true });
  await expectSheetLogo(page, "62mm", [0, 200, 0, 255]);
  await expect(page.locator("#setlist-sheet .sheet-logo-row")).toHaveClass(/align-right/);

  await page.locator("#save-setlist").click();
  await expect(page.locator("#status")).toContainText("Saved “Main Gig”");
  expect(
    (await fakeSnapshot(page)).setlists.find((setlist) => setlist.id === "set-main")?.logo,
  ).toEqual({ file_name: null, width_mm: 62, alignment: "Right" });

  // Re-selecting reloads the saved geometry into the controls and the sheet.
  await selectSetlist(page, "set-other");
  await expect(width).toHaveValue("40");
  await selectSetlist(page, "set-main");
  await expect(width).toHaveValue("62");
  await expect(page.locator("#logo-width-value")).toHaveText("62 mm");
  await expect(page.locator('input[name="logo-alignment"][value="Right"]')).toBeChecked();
  await expectSheetLogo(page, "62mm", [0, 200, 0, 255]);
  await expect(page.locator("#setlist-sheet .sheet-logo-row")).toHaveClass(/align-right/);
});

test("F27 gates 4-5: showing-line copy for own, artist, and no-logo cases", async ({
  page,
}) => {
  const seed: Seed = {
    artists: [
      makeArtist(ARTIST_A, "The Band", "artist-logo.png"),
      makeArtist(ARTIST_B, "Guest Artist"),
    ],
    songs: [OPENER],
    setlists: [
      makeSetlist({
        id: "set-own",
        title: "Own Gig",
        artist_id: ARTIST_A,
        items: [{ Song: OPENER }],
        logo: { file_name: "own-logo.png", width_mm: 40, alignment: "Center" },
      }),
      makeSetlist({
        id: "set-artist",
        title: "Artist Gig",
        artist_id: ARTIST_A,
        items: [{ Song: OPENER }],
      }),
      makeSetlist({
        id: "set-none",
        title: "Plain Gig",
        artist_id: ARTIST_B,
        items: [{ Song: OPENER }],
      }),
    ],
    logoFiles: {
      "artist-logo.png": Array.from(GREEN_PNG),
      "own-logo.png": Array.from(RED_PNG),
    },
  };
  await openApp(page, seed);
  await enterArtist(page, ARTIST_A);

  await selectSetlist(page, "set-own");
  await expectSheetLogo(page, "40mm", [255, 0, 0, 255]);
  await expect(page.locator("#logo-showing")).toHaveText(
    "Setlist logo — size applies to this setlist only.",
  );

  await selectSetlist(page, "set-artist");
  await expectSheetLogo(page, "40mm", [0, 200, 0, 255]);
  await expect(page.locator("#logo-showing")).toHaveText(
    "“The Band” logo (from the artist) — size applies to this setlist only.",
  );

  await page.locator("#setlist-artist-filter").selectOption(ARTIST_B);
  await expect(page.locator("#setlist-artist-filter")).toHaveValue(ARTIST_B);
  await cancelUnfiledAssignOffer(page);
  await selectSetlist(page, "set-none");
  await expect(page.locator("#logo-showing")).toHaveText(
    "No logo yet — add an image above, or add one to “Guest Artist” and it will appear here.",
  );
  await expect(sheetLogo(page)).toHaveCount(0);
  await expect(page.locator("#setlist-sheet .sheet-logo-placeholder")).toHaveCount(0);
});

test("#3 split of an already-suffixed title does not stack suffixes", async ({ page }) => {
  const seed: Seed = {
    artists: [makeArtist(ARTIST_A, "The Band")],
    songs: [OPENER, CLOSER],
    setlists: [
      makeSetlist({
        id: "set-split-source",
        title: "Evening Gig (split)",
        artist_id: ARTIST_A,
        items: [
          { Song: OPENER },
          { Break: { duration_secs: 900, note: null, label: "Intermission" } },
          { Song: CLOSER },
        ],
      }),
    ],
  };
  await openApp(page, seed);
  await enterArtist(page, ARTIST_A);
  await selectSetlist(page, "set-split-source");

  await page.locator("#split-setlist").click();
  const dialog = page.getByRole("dialog", { name: "Split “Evening Gig (split)” after…" });
  await expect(dialog).toBeVisible();
  await dialog.locator(".dialog-choice-entry", { hasText: "After song 1" }).click();

  await expect(page.locator("#status")).toContainText(
    "second half saved as “Evening Gig (split 2)”.",
  );
  const snapshot = await fakeSnapshot(page);
  const titles = snapshot.setlists.map((setlist) => setlist.title);
  expect(titles).toContain("Evening Gig (split 2)");
  expect(titles.some((title) => title.includes("(split) (split)"))).toBe(false);
  const second = snapshot.setlists.find((setlist) => setlist.title === "Evening Gig (split 2)");
  expect(second?.items).toHaveLength(2);
  expect(second?.items[0]).toMatchObject({
    Break: { label: "Intermission", duration_secs: 900 },
  });
});
