---
name: StageSheet
description: Setlists that print clean.
colors:
  pine: "#17564a"
  pine-deep: "#114238"
  ink: "#1c1b19"
  ink-soft: "#625c52"
  paper: "#ffffff"
  aged-paper: "#f1eee7"
  canvas-deep: "#e7e2d7"
  hairline: "#d8d2c6"
  hairline-strong: "#b9b1a2"
  danger: "#8f3527"
  focus-blue: "#0b63c5"
  warning-tint: "#fdf1d7"
  warning-ink: "#714700"
  success-ink: "#145c3f"
  wash: "#f6f4ef"
  card-tint: "#fbfaf7"
typography:
  display:
    fontFamily: "Iowan Old Style, Palatino Linotype, Palatino, Georgia, serif"
    fontSize: "30px"
    fontWeight: 600
    lineHeight: 1.05
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "Iowan Old Style, Palatino Linotype, Palatino, Georgia, serif"
    fontSize: "26px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.01em"
  title:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1.45
    letterSpacing: "0em"
  body:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  label:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "11px"
    fontWeight: 700
    lineHeight: 1.45
    letterSpacing: "0.08em"
  button:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 650
    lineHeight: 1.45
    letterSpacing: "0em"
  sheet:
    fontFamily: "Helvetica Neue, Helvetica, Arial, Liberation Sans, sans-serif"
    fontSize: "12pt"
    fontWeight: 400
    lineHeight: 1.3
    letterSpacing: "0em"
  sheet-title:
    fontFamily: "Helvetica Neue, Helvetica, Arial, Liberation Sans, sans-serif"
    fontSize: "26pt"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "-0.01em"
rounded:
  sm: "7px"
  md: "12px"
  lg: "16px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  xxl: "24px"
  tap: "44px"
components:
  button:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "44px"
    typography: "{typography.button}"
  button-primary:
    backgroundColor: "{colors.pine}"
    textColor: "{colors.paper}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "44px"
    typography: "{typography.button}"
  button-primary-hover:
    backgroundColor: "{colors.pine-deep}"
  button-danger:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.danger}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "44px"
    typography: "{typography.button}"
  icon-button:
    backgroundColor: "transparent"
    textColor: "{colors.ink-soft}"
    rounded: "{rounded.pill}"
    size: "44px"
  text-field:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "9px 12px"
    height: "44px"
    typography: "{typography.body}"
  segmented:
    backgroundColor: "{colors.wash}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "3px"
    height: "44px"
    typography: "{typography.button}"
  segmented-selected:
    backgroundColor: "{colors.pine}"
    textColor: "{colors.paper}"
    rounded: "{rounded.pill}"
  badge:
    backgroundColor: "{colors.aged-paper}"
    textColor: "{colors.ink-soft}"
    rounded: "{rounded.pill}"
    padding: "2px 9px"
    height: "24px"
    typography: "{typography.label}"
  pane:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.lg}"
    padding: "16px"
---

# Design System: StageSheet

## Overview

**Creative North Star: "The Rehearsal Room"**

StageSheet looks like the table in a rehearsal room: a warm, slightly aged
surface, white sheets of paper laid on it, and one good pen. Nothing on screen
performs. The workspace is a place where a band member does a job — keep the
library, build the running order, check the runtime — and the visual system
earns trust by being quiet, precise, and legible at arm's length.

The world is paper, not stage. Chrome sits on aged paper (`#f1eee7`), controls
are white cards with hairline warm borders, and the single saturated colour is a
deep pine green that marks only the primary action and the current selection.
Depth is conveyed by hairlines and by the paper itself lifting off the desk —
never by decorative shadow. The one place the system turns fully black on white
is the printable A4 sheet, which is deliberately outside the world: no tint, no
radius, no chrome.

Two voices do all the talking: a book serif (Iowan Old Style / Palatino) for the
moments where the product speaks in its own voice — the brand, the artist
dialog — and a system sans for every control. Offline is a hard constraint, so
there are no webfonts; the serif is whatever the machine already owns.

**Key Characteristics:**
- Warm paper neutrals with a single deep-pine accent.
- Flat surfaces, 1px warm hairlines, shadow reserved for real lift.
- Serif display voice, sans control voice, Helvetica paper voice.
- Pill-shaped actions; 7px fields; 12–16px cards; square paper.
- 44px targets and a visible 3px focus ring everywhere.
- Tabular numerals for every time, tempo, count, and date.

## Colors

A warm, low-chroma paper palette with one saturated green; every other colour is
a signal, never a mood.

### Primary
- **Deep Pine** (`{colors.pine}`): the product's only expressive colour. Fills
  the primary button, the selected segment of any segmented control, checkbox
  and range accents, the brand mark stroke, and the 2px ring on a drag target.
  It never colours body text, headings, or backgrounds.
- **Pine Deep** (`{colors.pine-deep}`): hover/pressed state for pine fills only.

### Secondary
- **Signal Rust** (`{colors.danger}`): destructive text and borders. Always as a
  hairline or a text colour; never as a filled block.
- **Focus Blue** (`{colors.focus-blue}`): the keyboard focus ring, 3px, offset
  2px. The only cool hue in the system, and the reason focus can never be
  confused with selection.
- **Caution Amber** (`{colors.warning-tint}` / `{colors.warning-ink}`): the
  unsaved-changes badge and preview legibility hints.
- **Confirm Green** (`{colors.success-ink}`): the status line's success state.

### Neutral
- **Warm Charcoal** (`{colors.ink}`): all UI text.
- **Soft Charcoal** (`{colors.ink-soft}`): labels, metadata, secondary prose.
- **Paper** (`{colors.paper}`): cards, fields, menus, and the printed sheet.
- **Aged Paper** (`{colors.aged-paper}`): the canvas behind the workspace and the
  badge fill.
- **Canvas Deep** (`{colors.canvas-deep}`): the preview tray the sheet sits in.
- **Hairline** (`{colors.hairline}`) / **Hairline Strong**
  (`{colors.hairline-strong}`): 1px separators and control borders; strong is
  the hover state.
- **Wash** (`{colors.wash}`) / **Card Tint** (`{colors.card-tint}`): the
  segmented track and the hover fill of quiet rows.

### Named Rules
**The Ink-on-Paper Rule.** UI chrome is warm; the sheet is not. `#setlist-sheet`
and every paginated frame are pure black on pure white, with no tint, radius,
shadow, or theme. If a screen-side idea would make the paper prettier, it loses.

**The One Green Rule.** Deep Pine covers at most a few percent of any screen:
one filled primary button, one selected segment, the mark. Its rarity is what
makes it read as "this is the action."

## Typography

**Display Font:** Iowan Old Style (with Palatino Linotype, Palatino, Georgia,
serif) — system serif, no webfonts.
**Body Font:** system UI sans (`ui-sans-serif`, `system-ui`, Segoe UI, Roboto).
**Sheet Font:** Helvetica Neue / Helvetica / Arial / Liberation Sans.

**Character:** A book serif for the product's own voice, a neutral sans for every
thing the user operates, and Helvetica for the paper. The pairing is deliberately
small: serif appears twice — brand and dialog heading — and nowhere else.

### Hierarchy
- **Display** (600, 30px, 1.05, −0.01em): landing/dialog headings only.
- **Headline** (600, 26px, 1.0, −0.01em): the StageSheet brand title.
- **Title** (700, 15px): in-pane section headings such as "Running order".
- **Body** (400, 14px, 1.45): all UI copy, inputs, and list text.
- **Label** (700, 11px, 0.08em, uppercase): field labels, legends, pane headings
  (13px/800 at 0.12em), and micro-headings on forms.
- **Sheet** (400, 12pt, 1.3, Helvetica): the printable table; song titles 13.5pt
  at 650, notes 9.5pt italic, the sheet title 26pt at 700, the kicker 8.5pt at
  700 with 0.28em tracking.

### Named Rules
**The Two Voices Rule.** The serif never appears below 26px and never inside a
control, button, or field. If a heading is part of operating the app, it is sans
and uppercase.

**The Tabular Rule.** Every duration, BPM, count, date, and total uses
`font-variant-numeric: tabular-nums`, so columns line up and numbers do not
jitter while editing.

## Layout

A three-column workspace on aged paper: a 250–280px library, a 360–440px
setlist editor, and a flexible preview, separated by 16px gaps inside 20px page
padding. At 1241px and wider the workspace fills the window height once the app
bar and status line are placed: each column is an independent scroll region and
the page itself never scrolls, so the sheet tray keeps its own scrollbar
beneath a still toolbar and the sheet stays in view while the editor scrolls.
The preview stacks a toolbar over one status/guidance line, a compact Sheet
strip (Pages plus column checks), and the paper.

The app bar is sticky, translucent white over a 10px blur, with the scope
selects and the setlist actions in two groups divided by a hairline. The printed
preview is an A4 box scaled by a single `--sheet-scale` variable, sitting in a
tray with a faint diagonal stripe so the paper edge is always legible.

Breakpoints: below 1241px the page scrolls again and panes cap at
`calc(100vh - 148px)`; at 1240px the grid drops to two columns and the preview
spans the full width below; at 820px everything stacks, the app bar groups stack
and gain a top divider, and panes take their natural height; at 520px item rows
drop the action column below the title. Every control is at least 44px tall at
all sizes.

## Elevation & Depth

Flat with hairlines. Panes sit on the canvas with a 1px warm border and a 2px
ambient shadow so faint it reads as an edge, not a lift. Real elevation is
reserved for things that genuinely float: the paper sheet, menus, and modal
dialogs.

### Shadow Vocabulary
- **Pane edge** (`box-shadow: 0 1px 2px rgb(28 27 25 / 0.04)`): the resting
  workspace card. Barely there.
- **Paper lift** (`0 18px 44px rgb(28 27 25 / 0.18), 0 2px 6px rgb(28 27 25 / 0.12)`):
  the A4 sheet in the preview and its page frames.
- **Menu** (`0 12px 28px rgb(28 27 25 / 0.16)`): the export popover.
- **Dialog** (`0 18px 60px rgb(0 0 0 / 0.25)`): the landing and choice dialogs,
  over a 45% warm scrim.
- **Drop ring** (`0 0 0 2px rgb(23 86 74 / 0.16)`): drag target and inline-edit
  focus, a ring rather than a shadow.

### Named Rules
**The Paper Lifts Rule.** Shadow means "this is a separate sheet of paper." If a
surface is part of the desk, it gets a hairline, not a shadow.

## Shapes

Actions are pills (999px); fields are gently rounded (7px); cards and panes are
12–16px. Borders are always 1px warm hairlines, darkening to Hairline Strong on
hover rather than thickening. Nested forms are separated by 1px *dashed* rules —
the visual language for "this belongs to the row above." The printed sheet is
the one square object in the product: 0 radius, 0 border, 0 fill.

### Named Rules
**The Square Sheet Rule.** Nothing inside the printable sheet is rounded,
tinted, or shadowed. Its geometry is A4 and its ink is black; that is the whole
treatment.

## Components

### Buttons
- **Shape:** full pill (999px), minimum 44px tall, 16px horizontal padding.
- **Primary:** Deep Pine fill, white text, 13px/650. One per view; Save is it.
- **Secondary:** Paper fill, hairline border, Warm Charcoal text; hover darkens
  the border to Hairline Strong and the fill to Card Tint.
- **Quiet:** transparent fill and border at rest for repeated row actions such
  as the library's Add; hover reveals the hairline and a Wash fill. Label and
  44px target stay unchanged.
- **Danger:** Paper fill, Signal Rust text and a tinted rust hairline. In the
  app bar it gains a 2px border and 800 weight so Delete never reads as just
  another button in the group.
- **Hover / Focus:** 120ms colour transitions only; `:active` shifts 1px down;
  focus is the 3px blue ring at 2px offset. Disabled drops to 45% opacity and
  keeps `aria-disabled` focusable when the reason must be announced.
- **Small:** same 44px target, 13px padding, 12.5px text.
- **Icon button:** 44×44 circle, transparent until hover, then hairline border
  and Wash fill.

### Segmented control
A pill track (`{colors.wash}`) with 3px padding; the checked segment becomes a
Deep Pine pill with white text. Used for page layout and logo alignment. The
radio inputs are transparent overlays, so the control stays keyboard-native.

### Fields
- **Style:** white, 1px hairline, 7px radius, 44px minimum height, 9×12px
  padding. Labels are 11px/700 uppercase with 0.08em tracking, sitting 4–5px
  above the control.
- **Focus:** the global 3px blue ring at 2px offset; no glow, no border colour
  change.
- **Error:** the border turns Signal Rust (`.is-invalid`); errors are announced
  in the status line, not in inline tooltips.
- **Range / checkbox:** native controls tinted with `accent-color: pine`.

### Badges
Pill, 24px minimum height, Aged Paper fill and Soft Charcoal text at 12px/700,
tabular. The warning variant uses Caution Amber for the unsaved-changes state.

### Cards / Panes
- **Corner:** 16px for panes, 12px for inner rows and popovers, 24px padding for
  dialogs.
- **Background:** Paper on Aged Paper.
- **Border:** 1px Hairline; hover/selection shifts to Hairline Strong or Pine.
- **Shadow:** pane edge at rest; Paper Lift for the sheet and dialogs.
- **Internal rhythm:** 16px padding, 8–12px between controls, 6–8px between rows.

### Library and setlist rows
Library rows are 10px-radius cards on Card Tint with the title at 650 and a
12px tabular metadata line (key · tuning · capo · BPM · duration). The active scope
or filed setlist already names the artist, so the line repeats it only when
the row resolves to a different — legacy or guest — artist. Setlist rows are a
`26px / 1fr / auto` grid: number and drag grip, then title and meta, then
icon actions. Break rows switch to a dashed border on a warmer fill, so a break
reads as a gap in the running order rather than a song.

### Landing dialog
A centred white card (16px radius, 24px padding) over a 45% warm scrim, with a
serif 30px heading, one row per artist (44px logo thumb, name, `N songs · N
setlists`), and the backup block separated by a dashed rule. It is the only
place the serif appears at display size, and the only modal that owns the screen.

### Printable sheet (signature)
A4 portrait, 13×12mm margins, Helvetica, black on white. A centred kicker
("SETLIST") over the title, venue and date joined by a spaced middot, then a
fixed-layout table: `#` and Song left, Key/Tuning/BPM/Duration right, header row
with 1.2pt top and 0.8pt bottom rules, 0.4pt body hairlines, a footer with the
title and `N songs · total · StageSheet`. Column widths come from a `<colgroup>`
preset per visible column combination — never from `th` widths — and long
setlists shrink the table via a single `zoom` rather than reflowing.

## Do's and Don'ts

### Do:
- **Do** keep `#setlist-sheet` and every page frame at `#000` on `#fff`, with
  `color-scheme: light` and no tint, radius, or shadow.
- **Do** hold every interactive target to 44px and show the 3px blue focus ring
  at 2px offset. (Conformance target: WCAG 2.2 AA for app chrome — see
  `PRODUCT.md`; the printed sheet is excluded.)
- **Do** use the serif only at 26px or larger, and only for the brand and dialog
  headings.
- **Do** set numbers, durations, and dates in tabular numerals.
- **Do** separate surfaces with 1px hairlines and use shadow only for paper,
  menus, and dialogs.
- **Do** keep Deep Pine on the primary action, the current selection, and the
  mark — and nowhere else.

### Don't:
- **Don't** give the sheet a dark-stage theme, a tint, or a coloured row state,
  even in the on-screen preview.
- **Don't** drift toward a DAW or spreadsheet: no dense icon toolbars, no
  cell-grid backgrounds, no colour-coded rows.
- **Don't** use pure `#000` in the UI chrome; chrome text is Warm Charcoal.
- **Don't** add a dark theme or a `prefers-color-scheme` variant; the interface
  is light-only and declares `color-scheme: light`.
- **Don't** add webfonts or network-loaded assets — the app is offline.
- **Don't** round, border, or shadow the paper.
- **Don't** use shadow as decoration on resting workspace surfaces.
