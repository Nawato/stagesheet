import { expect, test } from "@playwright/test";

import {
  enterArtist,
  makeArtist,
  makeSetlist,
  makeSong,
  openApp,
  selectSetlist,
  type Seed,
} from "./support";

const ARTIST_ID = "artist-vector";
const SONG_A = makeSong({
  id: "song-a",
  title: "Opener",
  artist: "The Band",
  artist_id: ARTIST_ID,
  key: "Em",
  duration_secs: 240,
  bpm: 120,
});
const SONG_B = makeSong({
  id: "song-b",
  title: "Closer",
  artist: "The Band",
  artist_id: ARTIST_ID,
  key: "G",
  duration_secs: 300,
  bpm: 110,
});

function vectorSeed(
  logoFileName: string | null,
  options: { artistLogoFileName?: string | null; pageMode?: "Single" | "Multiple" } = {},
): Seed {
  return {
    artists: [makeArtist(ARTIST_ID, "The Band", options.artistLogoFileName ?? null)],
    songs: [SONG_A, SONG_B],
    setlists: [
      makeSetlist({
        id: "set-vector",
        title: "Vector Gig",
        artist_id: ARTIST_ID,
        venue: "Matrix",
        items: [{ Song: SONG_A }, { Song: SONG_B }],
        logo: { file_name: logoFileName, width_mm: 40, alignment: "Center" },
        page_mode: options.pageMode ?? "Single",
      }),
    ],
    logoFiles: Object.fromEntries(
      [logoFileName, options.artistLogoFileName ?? null]
        .filter((name): name is string => Boolean(name))
        .map((name) => [
          name,
          Array.from(
            new TextEncoder().encode(
              name.endsWith(".svg")
                ? '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
                : "%PNG-fake",
            ),
          ),
        ]),
    ),
  };
}

async function vectorPdfCalls(page: import("@playwright/test").Page) {
  return page.evaluate(() => (window as any).__STAGESHEET_FAKE__.vectorPdfCalls());
}

async function exports(page: import("@playwright/test").Page) {
  return page.evaluate(() => (window as any).__STAGESHEET_FAKE__.exports());
}

test("vector PDF export calls the backend and writes %PDF bytes", async ({ page }) => {
  await openApp(page, vectorSeed("logo.png"));
  await enterArtist(page, ARTIST_ID);
  await selectSetlist(page, "set-vector");

  await page.locator("#export-setlist").click();
  await page.locator('[data-export-format="pdf-vector"]').click();

  await expect(page.locator("#status")).toContainText("Exported PDF (vector text):");
  // Recorded Single-mode divergence: vector always paginates like Multiple.
  await expect(page.locator("#status")).toContainText(
    "Vector text paginates like Multiple mode",
  );

  const calls = await vectorPdfCalls(page);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.setlistId).toBe("set-vector");
  expect(calls[0]?.logoFileName).toBe("logo.png");

  const written = Object.values(await exports(page)) as number[][];
  expect(written).toHaveLength(1);
  const text = new TextDecoder().decode(new Uint8Array(written[0] ?? []));
  expect(text.startsWith("%PDF")).toBe(true);
});

test("SVG logo refuses vector export before any command call or write", async ({
  page,
}) => {
  await openApp(page, vectorSeed("logo.svg"));
  await enterArtist(page, ARTIST_ID);
  await selectSetlist(page, "set-vector");

  await page.locator("#export-setlist").click();
  await page.locator('[data-export-format="pdf-vector"]').click();

  await expect(page.locator("#status")).toContainText("SVG");
  await expect(page.locator("#status")).toContainText("raster PDF");
  expect(await vectorPdfCalls(page)).toEqual([]);
  expect(await exports(page)).toEqual({});
});

test("vector export with no logo sends null bytes and null file name", async ({ page }) => {
  await openApp(page, vectorSeed(null));
  await enterArtist(page, ARTIST_ID);
  await selectSetlist(page, "set-vector");

  await page.locator("#export-setlist").click();
  await page.locator('[data-export-format="pdf-vector"]').click();

  await expect(page.locator("#status")).toContainText("Exported PDF (vector text):");
  const calls = await vectorPdfCalls(page);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.logoFileName).toBeNull();
  expect(calls[0]?.hasLogoBytes).toBe(false);
});

test("vector export resolves the artist logo when the setlist has none", async ({ page }) => {
  await openApp(page, vectorSeed(null, { artistLogoFileName: "artist-logo.png" }));
  await enterArtist(page, ARTIST_ID);
  await selectSetlist(page, "set-vector");

  await page.locator("#export-setlist").click();
  await page.locator('[data-export-format="pdf-vector"]').click();

  await expect(page.locator("#status")).toContainText("Exported PDF (vector text):");
  const calls = await vectorPdfCalls(page);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.logoFileName).toBe("artist-logo.png");
  expect(calls[0]?.hasLogoBytes).toBe(true);
});

test("vector export in Multiple mode omits the Single-fit divergence note", async ({ page }) => {
  await openApp(page, vectorSeed("logo.png"));
  await enterArtist(page, ARTIST_ID);
  await selectSetlist(page, "set-vector");
  await page.locator(".page-mode label", { hasText: "Multiple" }).click();

  await page.locator("#export-setlist").click();
  await page.locator('[data-export-format="pdf-vector"]').click();

  await expect(page.locator("#status")).toContainText("Exported PDF (vector text):");
  await expect(page.locator("#status")).not.toContainText(
    "Single-page fit is not applied",
  );
  expect(await vectorPdfCalls(page)).toHaveLength(1);
});
