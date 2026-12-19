/**
 * Feature 31 (issue #2): the sheet never prints an artist name — desktop QA
 * expressed as Chromium E2E (SKILL.md "Sheet markup and CSS" / "Export").
 *
 * Verified here: Single + Multiple sheet DOM text, TXT bytes (via the fake
 * dialog/fs capture in support.ts), PNG/PDF byte headers + dimensions, and
 * the window.print() call on a preflight-clean setlist.
 *
 * NOT coverable here (manual desktop QA only): the real native print dialog
 * and paper output, raster text/OCR and visual fidelity of PNG/PDF (bitmap
 * text is never read back), and WebKitGTK canvas/print behaviour.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  enterArtist,
  makeArtist,
  makeSetlist,
  makeSong,
  monthDate,
  openApp,
  selectSetlist,
  type Seed,
} from "./support";

const ARTIST_SCOPE = "artist-scope-f31";
const ARTIST_GUEST = "artist-guest-f31";

// Distinctive seeded artist strings: every one must stay off the sheet/TXT.
const SCOPE_NAME = "ScopeBandZz";
const GUEST_NAME = "GuestBandZz";
const LEGACY_NAME = "LegacyFreeTextZz";
const DANGLING_NAME = "DanglingBandZz";
const ALL_ARTIST_NAMES = [SCOPE_NAME, GUEST_NAME, LEGACY_NAME, DANGLING_NAME];

const ALPHA = makeSong({
  id: "song-alpha-f31",
  title: "Alpha TuneF31",
  artist: GUEST_NAME,
  artist_id: ARTIST_GUEST,
  key: "QzAlphaKey",
  tuning: "Drop D",
  capo: "2",
  bpm: 121,
  duration_secs: 240,
  notes: "Alpha commentF31",
});
const BETA = makeSong({
  id: "song-beta-f31",
  title: "Beta TuneF31",
  artist: LEGACY_NAME,
  artist_id: null,
  key: "QzBetaKey",
  bpm: 102,
  duration_secs: 180,
  notes: "Beta commentF31",
});
const GAMMA = makeSong({
  id: "song-gamma-f31",
  title: "Gamma TuneF31",
  artist: DANGLING_NAME,
  artist_id: "artist-missing-f31",
  key: "QzGammaKey",
  bpm: 99,
  duration_secs: 200,
  notes: "Gamma commentF31",
});
const MIXED_BREAK = {
  Break: { duration_secs: 600, note: "Break commentF31", label: "IntermissionF31" },
} as const;

function mixedItems() {
  return [{ Song: ALPHA }, MIXED_BREAK, { Song: BETA }, { Song: GAMMA }];
}

function mixedSeed(
  pageMode: "Single" | "Multiple" = "Single",
  manyRows = false,
): Seed {
  let items = mixedItems();
  const songs = [ALPHA, BETA, GAMMA];
  if (pageMode === "Multiple" || manyRows) {
    // Enough rows to force at least two A4 frames, so cloned headers/footers
    // on later pages are exercised too.
    const fillers = Array.from({ length: 42 }, (_, i) =>
      makeSong({
        id: `song-filler-f31-${i}`,
        title: `Filler TuneF31 ${i + 1}`,
        artist: i % 2 ? LEGACY_NAME : GUEST_NAME,
        artist_id: i % 2 ? null : ARTIST_GUEST,
        key: "Em",
        bpm: 100,
        duration_secs: 180,
        notes: `Filler commentF31 ${i + 1}`,
      }),
    );
    songs.push(...fillers);
    items = [
      { Song: ALPHA },
      ...fillers.map((song) => ({ Song: song })),
      { Song: BETA },
    ];
  }
  return {
    artists: [
      makeArtist(ARTIST_SCOPE, SCOPE_NAME),
      makeArtist(ARTIST_GUEST, GUEST_NAME),
    ],
    songs,
    setlists: [
      makeSetlist({
        id: "set-mixed-f31",
        title: "Mixed GigF31",
        artist_id: ARTIST_SCOPE,
        venue: "Matrix HallF31",
        date: monthDate(0),
        page_mode: pageMode,
        items,
      }),
    ],
  };
}

const CLEAN_ONE = makeSong({
  id: "song-clean-one-f31",
  title: "Clean OpenerF31",
  artist: SCOPE_NAME,
  artist_id: ARTIST_SCOPE,
  key: "Em",
  bpm: 120,
  duration_secs: 240,
  notes: "Clean commentF31",
});
const CLEAN_TWO = makeSong({
  id: "song-clean-two-f31",
  title: "Clean CloserF31",
  artist: SCOPE_NAME,
  artist_id: ARTIST_SCOPE,
  key: "G",
  bpm: 110,
  duration_secs: 180,
  notes: "Clean closer commentF31",
});

function cleanSeed(): Seed {
  return {
    artists: [makeArtist(ARTIST_SCOPE, SCOPE_NAME)],
    songs: [CLEAN_ONE, CLEAN_TWO],
    setlists: [
      makeSetlist({
        id: "set-clean-f31",
        title: "Clean GigF31",
        artist_id: ARTIST_SCOPE,
        venue: "Matrix HallF31",
        date: monthDate(0),
        items: [
          { Song: CLEAN_ONE },
          {
            Break: {
              duration_secs: 300,
              note: "Clean break commentF31",
              label: "HalfwayF31",
            },
          },
          { Song: CLEAN_TWO },
        ],
      }),
    ],
  };
}

async function openMixed(page: Page, pageMode: "Single" | "Multiple" = "Single") {
  await openApp(page, mixedSeed(pageMode));
  await enterArtist(page, ARTIST_SCOPE);
  await selectSetlist(page, "set-mixed-f31");
}

/** Drives Export -> <format> through the real menu; accepts a preflight dialog if one appears. */
async function driveExport(page: Page, format: "txt" | "png" | "pdf"): Promise<void> {
  await page.locator("#export-open-after").uncheck();
  await page.locator("#export-setlist").click();
  await expect(page.locator("#export-menu")).toBeVisible();
  await page.locator(`button[data-export-format="${format}"]`).click();
  const dialog = page.getByRole("dialog", { name: /Before you export/ });
  const appeared = await dialog
    .waitFor({ state: "visible", timeout: 3000 })
    .then(() => true)
    .catch(() => false);
  if (appeared) {
    await dialog.getByRole("button", { name: "Export anyway" }).click();
  }
  await expect(page.locator("#status")).toContainText(
    `Exported ${format.toUpperCase()}:`,
    { timeout: 60_000 },
  );
}

async function exportedText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const all = (window as any).__STAGESHEET_FAKE__.exports() as Record<
      string,
      number[]
    >;
    const path = Object.keys(all).find((entry) => entry.toLowerCase().endsWith(".txt"));
    if (!path) throw new Error("no TXT export captured");
    return new TextDecoder().decode(new Uint8Array(all[path]));
  });
}

/** Header/size probe evaluated in-page so large PNG/PDF bytes stay in the browser. */
async function exportedHeader(page: Page, ext: string) {
  return page.evaluate((extension) => {
    const all = (window as any).__STAGESHEET_FAKE__.exports() as Record<
      string,
      number[]
    >;
    const path = Object.keys(all).find((entry) =>
      entry.toLowerCase().endsWith(extension),
    );
    if (!path) throw new Error(`no ${extension} export captured`);
    const bytes = all[path];
    const u32 = (offset: number) =>
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0;
    return {
      path,
      length: bytes.length,
      signature: bytes.slice(0, 8),
      ihdr: String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]),
      width: u32(16),
      height: u32(20),
      head: String.fromCharCode(...bytes.slice(0, 5)),
    };
  }, ext);
}

function expectNoArtists(text: string): void {
  for (const name of ALL_ARTIST_NAMES) {
    expect(text, text).not.toContain(name);
  }
}

test.describe("F31 sheet never prints an artist name", () => {
  test("Single: sheet DOM excludes every seeded artist, titles/comments render", async ({
    page,
  }) => {
    await openMixed(page);

    // Non-vacuous seed: the editor rows do carry the differing artists.
    await expect(page.locator("#item-list")).toContainText(GUEST_NAME);
    await expect(page.locator("#item-list")).toContainText(LEGACY_NAME);

    const text = (await page.locator("#setlist-sheet").textContent()) ?? "";
    expectNoArtists(text);
    for (const expected of [
      "Alpha TuneF31",
      "Alpha commentF31",
      "Beta TuneF31",
      "Beta commentF31",
      "Gamma TuneF31",
      "Gamma commentF31",
      "IntermissionF31",
      "Break commentF31",
      "10 min",
    ]) {
      expect(text).toContain(expected);
    }
    await expect(page.locator("#setlist-sheet .song-row")).toHaveCount(3);
    await expect(page.locator("#setlist-sheet .break-row")).toHaveCount(1);
    await expect(page.locator("#sheet-pages .sheet-page")).toHaveCount(0);
  });

  test("Multiple: every frame header/footer is artist-free", async ({ page }) => {
    // Seed as Single (the tall sheet is hidden in Multiple mode, which
    // openApp's visibility wait cannot accept), then flip the Pages radio —
    // the real user path into the frame stack.
    await openApp(page, mixedSeed("Single", true));
    await enterArtist(page, ARTIST_SCOPE);
    await selectSetlist(page, "set-mixed-f31");
    await page.locator(".page-mode label", { hasText: "Multiple" }).click();
    await expect
      .poll(() => page.locator("#sheet-pages .sheet-page").count(), {
        timeout: 15_000,
      })
      .toBeGreaterThanOrEqual(2);

    const frames = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#sheet-pages .sheet-page")).map((frame) => ({
        text: frame.textContent ?? "",
        header: frame.querySelector(".sheet-brand")?.textContent ?? "",
        footer: frame.querySelector(".sheet-page-footer")?.textContent ?? "",
      })),
    );
    expect(frames.length).toBeGreaterThanOrEqual(2);
    for (const frame of frames) {
      expectNoArtists(frame.text);
      expectNoArtists(frame.header);
      expectNoArtists(frame.footer);
      expect(frame.header).toContain("Mixed GigF31");
      expect(frame.footer).toContain("StageSheet");
    }
    expect(frames[0].text).toContain("Alpha TuneF31");
    expect(frames.at(-1)?.text).toContain("Beta TuneF31");
  });

  test("TXT export: no artist names, titles/comments/break render", async ({ page }) => {
    await openMixed(page);
    await driveExport(page, "txt");

    const text = await exportedText(page);
    expectNoArtists(text);
    for (const expected of [
      "Mixed GigF31",
      "Alpha TuneF31",
      "Alpha commentF31",
      "Beta TuneF31",
      "Beta commentF31",
      "Gamma TuneF31",
      "Gamma commentF31",
      "IntermissionF31",
      "Break commentF31",
      "10 min",
      "QzAlphaKey",
      "Drop D · Capo 2",
      "121 BPM",
      "StageSheet",
    ]) {
      expect(text).toContain(expected);
    }
  });

  test("TXT export: hidden Key column drops key values", async ({ page }) => {
    await openMixed(page);
    await page.locator("#sheet-option-key").uncheck();
    await expect(page.locator("#setlist-sheet .col-key")).toHaveCount(0);

    await driveExport(page, "txt");
    const text = await exportedText(page);
    expectNoArtists(text);
    expect(text).not.toContain("QzAlphaKey");
    expect(text).not.toContain("QzBetaKey");
    expect(text).toContain("Alpha TuneF31");
    expect(text).toContain("Drop D · Capo 2");
  });

  test("PNG export: signature + IHDR 2480x3508 for a short sheet", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(180_000);
    await openMixed(page);
    await driveExport(page, "png");

    const info = await exportedHeader(page, ".png");
    expect(info.path).toContain("Mixed GigF31.png");
    expect(info.signature).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(info.ihdr).toBe("IHDR");
    expect(info.width).toBe(2480);
    expect(info.height).toBe(3508);
    expect(info.length).toBeGreaterThan(10_000);
  });

  test("PDF export: %PDF header and non-trivial size", async ({ page }, testInfo) => {
    testInfo.setTimeout(180_000);
    await openMixed(page);
    await driveExport(page, "pdf");

    const info = await exportedHeader(page, ".pdf");
    expect(info.path).toContain("Mixed GigF31.pdf");
    expect(info.head).toBe("%PDF-");
    expect(info.length).toBeGreaterThan(5_000);
  });

  test("Print: clean setlist invokes window.print once, printed DOM artist-free", async ({
    page,
  }) => {
    await openApp(page, cleanSeed());
    await enterArtist(page, ARTIST_SCOPE);
    await selectSetlist(page, "set-clean-f31");

    await page.evaluate(() => {
      (window as any).__printCalls = 0;
      (window as any).__printedText = "";
      window.print = () => {
        (window as any).__printCalls += 1;
        (window as any).__printedText =
          document.querySelector("#setlist-sheet")?.textContent ?? "";
      };
    });

    await page.locator("#print-setlist").click();
    await expect
      .poll(() => page.evaluate(() => (window as any).__printCalls as number), {
        timeout: 15_000,
      })
      .toBe(1);
    // Preflight-clean: no "Before you print" dialog was needed.
    await expect(page.getByRole("dialog", { name: /Before you print/ })).toBeHidden();

    const printedText = await page.evaluate(
      () => (window as any).__printedText as string,
    );
    // Limitation: this asserts the DOM the print path renders, not the real
    // print dialog/paper output (manual desktop QA; see file header).
    expectNoArtists(printedText);
    expect(printedText).toContain("Clean OpenerF31");
    expect(printedText).toContain("Clean commentF31");
    expect(printedText).toContain("HalfwayF31");
  });
});
