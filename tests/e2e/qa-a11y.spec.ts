/**
 * #46 desktop-QA lane, Chromium-only: the unverified a11y behaviours from the
 * #21 audit insofar as headless Chromium can verify them (inert background,
 * focus trap/entry/exit, :focus-visible heuristic, 320px reflow, zoom).
 * Real WebKitGTK/WebView2/WKWebView engines, real screen readers
 * (JAWS/NVDA/VoiceOver) and native select/file-input rendering stay
 * unverified — see the per-item verdicts in the #46 report. Status
 * announcements are covered by #45 in features.spec.ts and not duplicated.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";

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
  duration_secs: 240,
});

/** Two filed artists, one filed song + setlist, no unfiled records. */
function qaSeed(): Seed {
  return {
    artists: [makeArtist(ARTIST_A, "The Band"), makeArtist(ARTIST_B, "Guest Artist")],
    songs: [OPENER],
    setlists: [
      makeSetlist({
        id: "set-current",
        title: "Current Gig",
        artist_id: ARTIST_A,
        items: [{ Song: OPENER }],
      }),
    ],
  };
}

async function openWorkspace(page: Page): Promise<void> {
  await openApp(page, qaSeed());
  await enterArtist(page, ARTIST_A);
}

interface InertState {
  header: boolean;
  main: boolean;
  landingOverlay: boolean;
}

async function inertState(page: Page): Promise<InertState> {
  return page.evaluate(() => {
    const inert = (selector: string) =>
      document.querySelector(selector)?.hasAttribute("inert") ?? false;
    return {
      header: inert(".app-shell > header"),
      main: inert(".app-shell > main"),
      landingOverlay: inert("#landing-overlay"),
    };
  });
}

interface ActiveInfo {
  id: string;
  label: string;
  inLanding: boolean;
  inHeaderOrMain: boolean;
}

async function activeInfo(page: Page): Promise<ActiveInfo> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    const describe = (el: HTMLElement | null) =>
      el?.getAttribute("aria-label") ??
      el?.id ??
      el?.textContent?.trim().slice(0, 40) ??
      "";
    return {
      id: active?.id ?? "",
      label: describe(active),
      inLanding: Boolean(active && document.getElementById("landing-card")?.contains(active)),
      inHeaderOrMain: Boolean(
        active &&
          (document.querySelector(".app-shell > header")?.contains(active) ||
            document.querySelector(".app-shell > main")?.contains(active)),
      ),
    };
  });
}

interface FocusStyle {
  focused: boolean;
  focusVisible: boolean;
  outlineWidth: string;
  outlineStyle: string;
  outlineColor: string;
  boxShadow: string;
}

async function focusStyle(locator: Locator): Promise<FocusStyle> {
  return locator.evaluate((el) => {
    const computed = getComputedStyle(el);
    return {
      focused: document.activeElement === el,
      focusVisible: el.matches(":focus-visible"),
      outlineWidth: computed.outlineWidth,
      outlineStyle: computed.outlineStyle,
      outlineColor: computed.outlineColor,
      boxShadow: computed.boxShadow,
    };
  });
}

async function expectBoxWithin(locator: Locator, width: number, label: string): Promise<void> {
  const box = await locator.boundingBox();
  expect(box, `${label} has a box`).not.toBeNull();
  expect(box!.x, `${label} left edge`).toBeGreaterThanOrEqual(-0.5);
  expect(box!.x + box!.width, `${label} right edge`).toBeLessThanOrEqual(width + 0.5);
}

async function scrollWidths(page: Page) {
  return page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    visualScale: window.visualViewport?.scale ?? null,
    visualWidth: window.visualViewport?.width ?? null,
  }));
}

test("[Chromium-only] #46 landing overlay: header+workspace inert, initial focus inside, Tab reaches only landing controls", async ({
  page,
}) => {
  await openApp(page, qaSeed());

  const card = page.locator("#landing-card");
  await expect(page.locator("#landing-overlay")).toBeVisible();
  await expect(card).toHaveAttribute("role", "dialog");
  await expect(card).toHaveAttribute("aria-modal", "true");
  await expect(card).toHaveAttribute("aria-labelledby", "landing-title");
  expect(await inertState(page)).toEqual({ header: true, main: true, landingOverlay: false });

  // Initial focus lands inside the landing dialog, never on <body>.
  await expect
    .poll(async () => (await activeInfo(page)).inLanding)
    .toBe(true);

  // Every Tab up to the last landing control stays inside the landing;
  // the inert header/workspace controls are never reached. (Seed has 2
  // artists x open/edit/delete + New artist + Back up + Restore = 9 stops,
  // so 8 Tabs from the first stop land on Restore.)
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press("Tab");
    const active = await activeInfo(page);
    expect(active.inLanding, `Tab ${i + 1} stays in landing`).toBe(true);
    expect(active.inHeaderOrMain).toBe(false);
  }
  await expect(page.locator("#backup-restore")).toBeFocused();

  // One more Tab wraps to the first landing control (#46 trap fix); the
  // inert background is never reached.
  await page.keyboard.press("Tab");
  const afterLast = await activeInfo(page);
  expect(afterLast.inHeaderOrMain).toBe(false);
  expect(afterLast.inLanding).toBe(true);
  test.info().annotations.push({
    type: "qa-a11y-landing-tab-end",
    description: `Tab past last landing control in Chromium: ${JSON.stringify(afterLast)} (wrapped inside landing, background not reached)`,
  });
});

test("[Chromium-only] #46 landing Tab wrap-around from last control back to first", async ({
  page,
}) => {
  // Fixed from the #46 finding: the landing keydown handler now wraps Tab
  // at both edges (modal containment), where inert alone let focus escape
  // past the last control to <body>. Real WebKitGTK/WebView2/WKWebView
  // wrap behaviour remains unverified.
  await openApp(page, qaSeed());
  await expect.poll(async () => (await activeInfo(page)).inLanding).toBe(true);
  for (let i = 0; i < 8; i += 1) await page.keyboard.press("Tab");
  await expect(page.locator("#backup-restore")).toBeFocused();
  await page.keyboard.press("Tab");
  expect((await activeInfo(page)).inLanding).toBe(true);
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("#backup-restore")).toBeFocused();
});

test("[Chromium-only] #46 reopened landing: Escape closes and returns focus to the scope switcher", async ({
  page,
}) => {
  await openWorkspace(page);
  expect(await inertState(page)).toEqual({ header: false, main: false, landingOverlay: false });

  await page.locator("#setlist-artist-filter").selectOption("__landing__");
  await expect(page.locator("#landing-overlay")).toBeVisible();
  expect(await inertState(page)).toMatchObject({ header: true, main: true });
  await expect.poll(async () => (await activeInfo(page)).inLanding).toBe(true);

  await page.keyboard.press("Escape");
  await expect(page.locator("#landing-overlay")).toBeHidden();
  await expect(page.locator("#setlist-artist-filter")).toBeFocused();
  expect(await inertState(page)).toEqual({ header: false, main: false, landingOverlay: false });
});

test("[Chromium-only] #46 workspace confirm dialog: inert, Tab trap, aria, Escape cancels back to invoker", async ({
  page,
}) => {
  await openWorkspace(page);

  const invoker = page.getByRole("button", { name: "Remove Opener from the library" });
  await invoker.focus();
  await page.keyboard.press("Enter");

  const dialog = page.getByRole("dialog", { name: "Remove song?" });
  await expect(dialog).toBeVisible();
  const attrs = await dialog.evaluate((el) => ({
    role: el.getAttribute("role"),
    modal: el.getAttribute("aria-modal"),
    labelledby: el.getAttribute("aria-labelledby"),
    heading: document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent,
    describedby: el.getAttribute("aria-describedby"),
  }));
  expect(attrs).toMatchObject({ role: "dialog", modal: "true", heading: "Remove song?" });
  expect(attrs.describedby).toBeTruthy();

  // Workspace confirm: header/main inert (landing is hidden here; the
  // landing-context case is the next test).
  expect(await inertState(page)).toMatchObject({ header: true, main: true });

  // Tab trap cycles only the two dialog buttons, in both directions.
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const confirm = dialog.getByRole("button", { name: "Remove", exact: true });
  await expect(cancel).toBeFocused();
  const sequence: string[] = [];
  for (const key of ["Tab", "Tab", "Shift+Tab", "Shift+Tab"]) {
    await page.keyboard.press(key);
    sequence.push(
      (await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "")) || "",
    );
  }
  expect(sequence).toEqual(["Remove", "Cancel", "Remove", "Cancel"]);

  // Escape from the confirm button still cancels (safe default wins), the
  // song survives, and focus returns to the invoker.
  await confirm.focus();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(invoker).toBeFocused();
  expect((await fakeSnapshot(page)).songs.map((song) => song.id)).toContain("song-opener");
  expect(await inertState(page)).toEqual({ header: false, main: false, landingOverlay: false });
});

test("[Chromium-only] #46 confirm over landing: landing overlay inert while open, Escape restores invoker", async ({
  page,
}) => {
  await openApp(page, qaSeed());

  const invoker = page.getByRole("button", { name: "Delete artist Guest Artist" });
  await invoker.focus();
  await page.keyboard.press("Enter");

  const dialog = page.getByRole("dialog", { name: "Delete artist?" });
  await expect(dialog).toBeVisible();
  expect(await inertState(page)).toEqual({ header: true, main: true, landingOverlay: true });

  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const confirm = dialog.getByRole("button", { name: "Delete", exact: true });
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // Landing is still the open modal: background stays inert, landing does not.
  expect(await inertState(page)).toEqual({ header: true, main: true, landingOverlay: false });
  await expect(invoker).toBeFocused();
  expect((await fakeSnapshot(page)).artists.map((artist) => artist.id)).toContain(ARTIST_B);
});

test("[Chromium-only] #46 :focus-visible — keyboard ring visible; programmatic focus recorded as Chromium does it", async ({
  page,
}) => {
  await openWorkspace(page);

  // 1) Programmatic focus first, while the input modality is still the
  //    mouse click that entered the scope: record matches()/outline.
  await page.locator("#save-setlist").evaluate((el) => el.focus());
  const programmatic = await focusStyle(page.locator("#save-setlist"));
  expect(programmatic.focused).toBe(true);

  // 2) Real Tab keypress from Save -> Delete: Chromium keyboard modality
  //    must match :focus-visible with the house 3px ring (--focus #0b63c5).
  await page.keyboard.press("Tab");
  await expect(page.locator("#delete-setlist")).toBeFocused();
  const keyboard = await focusStyle(page.locator("#delete-setlist"));

  // 3) Programmatic focus again, now after keyboard modality: record too.
  await page.locator("#save-setlist").evaluate((el) => el.focus());
  const afterKeyboard = await focusStyle(page.locator("#save-setlist"));

  // Documented, not forced: no pass criterion is pinned on the two
  // programmatic cases (engine heuristic); the keyboard ring is asserted.
  // Chromium-observed (headless): mouse-modality programmatic focus ->
  // focusVisible:false, outlineStyle:none; Tab -> focusVisible:true,
  // solid 3px rgb(11, 99, 197); script focus right after Tab ->
  // focusVisible:true again (keyboard modality inherited).
  test.info().annotations.push({
    type: "qa-a11y-focus-visible",
    description: `programmatic=${JSON.stringify(programmatic)} keyboard=${JSON.stringify(keyboard)} programmaticAfterKeyboard=${JSON.stringify(afterKeyboard)}`,
  });

  expect(keyboard.focusVisible).toBe(true);
  expect(keyboard.outlineStyle).toBe("solid");
  expect(keyboard.outlineWidth).toBe("3px");
  expect(keyboard.outlineColor).toBe("rgb(11, 99, 197)");
});

test("[Chromium-only] #46 320px reflow: no horizontal overflow on landing or workspace; dirty badge reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openApp(page, qaSeed());

  await expect(page.locator("#landing-overlay")).toBeVisible();
  await expect
    .poll(async () => (await scrollWidths(page)).scrollWidth)
    .toBeLessThanOrEqual(320);
  await expectBoxWithin(
    page.locator('.landing-row[data-artist-id="artist-a"] .landing-artist'),
    320,
    "landing artist row",
  );

  await enterArtist(page, ARTIST_A);
  await expect
    .poll(async () => (await scrollWidths(page)).scrollWidth)
    .toBeLessThanOrEqual(320);
  for (const [selector, label] of [
    ["#setlist-artist-filter", "scope switcher"],
    ["#save-setlist", "Save"],
    ["#setlist-title", "setlist title"],
    ["#add-break", "Add break"],
  ] as const) {
    await expectBoxWithin(page.locator(selector), 320, label);
  }

  // Dirty badge semantics at 320px (DOM announcement covered by #45):
  // visible text inside the viewport width once the draft is edited.
  await page.locator("#setlist-title").fill("Renamed Gig");
  const badge = page.locator("#dirty-indicator");
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText("Unsaved changes");
  await expectBoxWithin(badge, 320, "dirty badge");
  expect((await scrollWidths(page)).scrollWidth).toBeLessThanOrEqual(320);
});

test("[Chromium-only] #46 200% zoom at 800px viewport: no horizontal overflow, primary controls reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await openWorkspace(page);
  await expect
    .poll(async () => (await scrollWidths(page)).scrollWidth)
    .toBeLessThanOrEqual(800);

  // Try real CDP page-scale zoom first; it only counts as 200% browser
  // zoom if the effective CSS layout width actually shrinks to ~400px.
  // Pinch scale that leaves layout width at 800 does not reflow, so fall
  // back to a 400px viewport emulation of the same effective width.
  // Chromium-observed: setPageScaleFactor(2) -> visualScale 2 /
  // visualWidth 400 but clientWidth/scrollWidth stay 800 (pinch only), so
  // the 400px-viewport fallback path is the one that asserts below.
  let effectiveWidth = 800;
  let zoomPath = "fallback-400px-viewport";
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    await page.waitForTimeout(250);
    const metrics = await scrollWidths(page);
    test.info().annotations.push({
      type: "qa-a11y-zoom",
      description: `CDP setPageScaleFactor=2 metrics=${JSON.stringify(metrics)}`,
    });
    if (metrics.clientWidth <= 450) {
      effectiveWidth = metrics.clientWidth;
      zoomPath = "cdp-pageScaleFactor";
    } else {
      await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
      await page.setViewportSize({ width: 400, height: 900 });
      effectiveWidth = 400;
    }
  } catch {
    await page.setViewportSize({ width: 400, height: 900 });
    effectiveWidth = 400;
  } finally {
    await session.detach().catch(() => undefined);
  }
  test.info().annotations.push({
    type: "qa-a11y-zoom-path",
    description: `path=${zoomPath} effectiveWidth=${effectiveWidth}`,
  });

  await expect
    .poll(async () => (await scrollWidths(page)).scrollWidth)
    .toBeLessThanOrEqual(effectiveWidth);
  for (const [selector, label] of [
    ["#setlist-artist-filter", "scope switcher"],
    ["#save-setlist", "Save"],
    ["#setlist-title", "setlist title"],
  ] as const) {
    await expectBoxWithin(page.locator(selector), effectiveWidth, label);
  }
  await expect(page.locator("#save-setlist")).toBeVisible();
});
