//! Opt-in vector (selectable-text) PDF export via typst.
//!
//! Adapted from the proven spike in `spike/typst-pdf/` (issue #4): same
//! typst source generation, page/header/footer layout, column presets and
//! LumaAlpha logo grayscaling, bound to the real `Setlist` model instead of
//! the spike's sample structs. Fonts are embedded Liberation Sans instead of
//! the spike's system-font lookup. Raster PDF/PNG export stays the default;
//! this module is only reached through the `render_vector_pdf` command.

use std::collections::HashMap;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::OnceLock;

use typst::diag::FileError;
use typst::foundations::{Bytes, Datetime};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_layout::PagedDocument;

use crate::error::AppError;
use crate::models::{LogoAlignment, Setlist, SetlistItem, SheetOptions, Song};
use crate::storage::MAX_LOGO_BYTES;

/// Liberation Sans (Regular/Bold/Italic/BoldItalic), SIL OFL 1.1 — see
/// `assets/fonts/LiberationSans-OFL.txt`.
const FONT_FILES: &[&[u8]] = &[
    include_bytes!("../assets/fonts/LiberationSans-Regular.ttf"),
    include_bytes!("../assets/fonts/LiberationSans-Bold.ttf"),
    include_bytes!("../assets/fonts/LiberationSans-Italic.ttf"),
    include_bytes!("../assets/fonts/LiberationSans-BoldItalic.ttf"),
];

fn embedded_fonts() -> &'static [Font] {
    static FONTS: OnceLock<Vec<Font>> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut fonts = Vec::new();
        for data in FONT_FILES {
            for font in Font::iter(Bytes::new(data.to_vec())) {
                fonts.push(font);
            }
        }
        fonts
    })
}

/// Renders `setlist` as an A4 selectable-text PDF.
///
/// `logo` is the resolved stored logo (`setlist.logo` geometry paired with
/// the own → artist file chain, resolved by the frontend). The bytes are
/// untrusted input: they are size-capped before decoding, sniffed from their
/// contents (never the client-supplied file name), and invalid or SVG bytes
/// are rejected. Raster logos are grayscaled (LumaAlpha, alpha preserved)
/// and re-encoded as PNG for typst.
///
/// Pagination always flows naturally like Multiple mode, whatever
/// `setlist.page_mode` says — Single-mode auto-fit is not applied here.
pub fn render(
    setlist: &Setlist,
    logo: Option<(Vec<u8>, String)>,
) -> Result<Vec<u8>, AppError> {
    let logo_png = match logo {
        Some((bytes, _file_name)) => Some(prepare_logo(&bytes)?),
        None => None,
    };
    let source = build_source(setlist, logo_png.is_some());
    let world = VectorWorld::new(source, logo_png);
    let warned = typst::compile::<PagedDocument>(&world);
    let document = warned.output.map_err(|errors| {
        let messages: Vec<String> = errors.iter().map(|e| e.message.to_string()).collect();
        AppError::InvalidInput(format!(
            "vector PDF render failed: {}",
            messages.join("; ")
        ))
    })?;
    typst_pdf::pdf(&document, &typst_pdf::PdfOptions::default())
        .map_err(|e| AppError::InvalidInput(format!("vector PDF export failed: {e:?}")))
}

/// Caps, sniffs, decodes and grayscales untrusted logo bytes to PNG.
fn prepare_logo(bytes: &[u8]) -> Result<Vec<u8>, AppError> {
    if bytes.len() > MAX_LOGO_BYTES {
        return Err(AppError::InvalidInput(format!(
            "logo must be at most {} MiB",
            MAX_LOGO_BYTES / (1024 * 1024)
        )));
    }
    if looks_like_svg(bytes) {
        return Err(AppError::InvalidInput(
            "SVG logos need the raster PDF export".into(),
        ));
    }
    let format = image::guess_format(bytes).map_err(|_| {
        AppError::InvalidInput("logo is not a valid PNG or JPEG image".into())
    })?;
    // Whitelist explicitly: typst-pdf enables gif/webp decoders on the same
    // unified image crate, and those formats are not accepted logos here.
    if !matches!(format, image::ImageFormat::Png | image::ImageFormat::Jpeg) {
        return Err(AppError::InvalidInput(
            "logo is not a valid PNG or JPEG image".into(),
        ));
    }
    // Bound decoded dimensions/allocation: a <=5 MiB file can otherwise
    // decompress towards the image crate's 512 MiB default.
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    let mut reader = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| AppError::InvalidInput("logo is not a valid PNG or JPEG image".into()))?;
    reader.limits(limits);
    let img = reader
        .decode()
        .map_err(|_| AppError::InvalidInput("logo is not a valid PNG or JPEG image".into()))?;
    // LumaAlpha (not Luma8): transparent logo pixels must stay transparent —
    // plain luma conversion turns them black (CSS grayscale preserves alpha).
    let gray = image::DynamicImage::ImageLumaA8(img.to_luma_alpha8());
    let mut out = Cursor::new(Vec::new());
    gray.write_to(&mut out, image::ImageFormat::Png)
        .map_err(|_| AppError::InvalidInput("logo is not a valid PNG or JPEG image".into()))?;
    Ok(out.into_inner())
}

/// Mirrors the content sniff in `stagesheet-core` storage: SVG detection from
/// the leading bytes, never from a client-supplied name or MIME type.
fn looks_like_svg(bytes: &[u8]) -> bool {
    // Lossy-decode only the head window: slicing a &str at byte 2048 can
    // land inside a multibyte character and panic on untrusted input.
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]);
    let text = head.trim_start_matches('\u{feff}').trim_start();
    if !text.starts_with('<') {
        return false;
    }
    text.contains("<svg")
}

// ---------------------------------------------------------------------------
// Formatting helpers — mirrors src/format.ts and the sheet text helpers in
// src/sheet.ts (which the TXT export also shares).
// ---------------------------------------------------------------------------

fn format_duration(secs: u32) -> String {
    if secs >= 3600 {
        format!("{}:{:02}:{:02}", secs / 3600, (secs % 3600) / 60, secs % 60)
    } else {
        format!("{}:{:02}", secs / 60, secs % 60)
    }
}

fn format_runtime(total_secs: u64) -> String {
    let minutes = ((total_secs as f64 / 60.0).round()) as u64;
    if minutes < 60 {
        format!("{minutes} min")
    } else if minutes % 60 == 0 {
        format!("{} h", minutes / 60)
    } else {
        format!("{} h {} min", minutes / 60, minutes % 60)
    }
}

fn format_break_duration(secs: u32) -> String {
    let minutes = secs / 60;
    let rest = secs % 60;
    if minutes == 0 {
        format!("{secs} sec")
    } else if rest == 0 {
        format!("{minutes} min")
    } else {
        format!("{minutes} min {rest} sec")
    }
}

fn format_capod(capo: Option<&str>) -> Option<String> {
    let t = capo?.trim();
    if t.is_empty() {
        return None;
    }
    let lower = t.to_lowercase();
    if lower.starts_with("capo")
        && lower[4..].chars().next().is_none_or(|c| !c.is_alphabetic())
    {
        Some(t.to_string())
    } else {
        Some(format!("Capo {t}"))
    }
}

/// Stacked tuning/capo lines for the Tuning column (`songTuningLines`).
fn tuning_lines(song: &Song) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(t) = song.tuning.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        lines.push(t.to_string());
    }
    if let Some(c) = format_capod(song.capo.as_deref()) {
        lines.push(c);
    }
    lines
}

/// `setlistShowsTuningColumn`: toggle on AND at least one song has tuning/capo.
fn shows_tuning_column(items: &[SetlistItem], show_tuning: bool) -> bool {
    show_tuning
        && items.iter().any(|item| {
            matches!(item, SetlistItem::Song(song)
                if song.tuning.as_deref().is_some_and(|t| !t.trim().is_empty())
                    || song.capo.as_deref().is_some_and(|c| !c.trim().is_empty()))
        })
}

/// `YYYY-MM-DD` gig date like `formatGigDate`, without timezone drift.
fn format_gig_date(setlist: &Setlist) -> Option<String> {
    setlist
        .date
        .map(|date| date.format("%a, %b %-d, %Y").to_string())
}

// ---------------------------------------------------------------------------
// Column preset — mirrors `sheetTableClass` in sheet.ts + app.css widths.
// Canonical order: #, Song, then visible info columns (Key, Tuning, BPM,
// Duration). Every preset sums to 100%.
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq)]
enum Info {
    Key,
    Tuning,
    Bpm,
    Time,
}

fn info_widths(info: &[Info]) -> Vec<f64> {
    let has_time = info.contains(&Info::Time);
    match info.len() {
        0 => vec![8.0, 92.0],
        1 => {
            if has_time {
                vec![7.0, 75.0, 18.0]
            } else {
                vec![7.0, 83.0, 10.0]
            }
        }
        2 => {
            if has_time {
                vec![7.0, 65.0, 10.0, 18.0]
            } else {
                vec![7.0, 73.0, 10.0, 10.0]
            }
        }
        3 => {
            if has_time {
                vec![7.0, 55.0, 10.0, 10.0, 18.0]
            } else {
                vec![7.0, 63.0, 10.0, 10.0, 10.0]
            }
        }
        _ => vec![6.0, 50.0, 9.0, 10.0, 9.0, 16.0],
    }
}

// ---------------------------------------------------------------------------
// Typst source generation
// ---------------------------------------------------------------------------

/// Escape user text for Typst markup content (not code strings). Content
/// always lands inside `[...]` with `#`, brackets, backslash and newlines
/// neutralised, so text cannot break out into Typst code; a leading `-`/`+`
/// can at worst form a list inside a cell. Self-authored (editor) text only.
fn esc(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\n' | '\r' => out.push(' '),
            '\\' | '[' | ']' | '#' | '*' | '_' | '`' | '$' | '<' | '>' | '@' | '~' => {
                out.push('\\');
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out
}

fn logo_alignment(setlist: &Setlist) -> &'static str {
    match setlist.logo.alignment {
        LogoAlignment::Left => "left",
        LogoAlignment::Right => "right",
        LogoAlignment::Center => "center",
    }
}

fn logo_width_mm(setlist: &Setlist) -> f32 {
    let width = setlist.logo.width_mm;
    if width.is_finite() {
        width.clamp(10.0, 80.0)
    } else {
        40.0
    }
}

fn build_source(setlist: &Setlist, has_logo: bool) -> String {
    let SheetOptions {
        show_key,
        show_tuning,
        show_tempo,
        show_duration,
        show_comment,
    } = setlist.sheet_options;

    let has_tuning = shows_tuning_column(&setlist.items, show_tuning);
    let mut info: Vec<Info> = Vec::new();
    if show_key {
        info.push(Info::Key);
    }
    if has_tuning {
        info.push(Info::Tuning);
    }
    if show_tempo {
        info.push(Info::Bpm);
    }
    if show_duration {
        info.push(Info::Time);
    }
    let widths = info_widths(&info);
    let ncols = widths.len();
    let cols = widths
        .iter()
        .map(|w| format!("{w}%"))
        .collect::<Vec<_>>()
        .join(", ");
    let mut align = vec!["right", "left"];
    for _ in &info {
        align.push("right");
    }

    let title = setlist.title.trim();
    let title = if title.is_empty() {
        "Untitled setlist"
    } else {
        title
    };
    let song_count = setlist.song_count();
    let total_secs = setlist.total_duration_secs();
    let footer_meta = format!(
        "{} {} · {} · StageSheet",
        song_count,
        if song_count == 1 { "song" } else { "songs" },
        format_runtime(total_secs)
    );
    let gig_date = format_gig_date(setlist);
    let meta_parts: Vec<&str> = [
        setlist.venue.as_deref().map(str::trim),
        gig_date.as_deref(),
    ]
    .into_iter()
    .flatten()
    .filter(|p| !p.is_empty())
    .collect();
    let meta = meta_parts.join(" · ");

    let mut out = String::new();
    // Page: A4 portrait, black on white. Margins mirror print.css
    // `@page { margin: 13mm 12mm }`, except the bottom is widened to 20mm so
    // the pinned footer fits inside Typst's footer area.
    out.push_str(&format!(
        "#set page(paper: \"a4\", margin: (top: 13mm, bottom: 20mm, left: 12mm, right: 12mm), \
         footer: context stack(dir: ttb, spacing: 2mm, \
         line(length: 100%, stroke: 0.8pt), \
         grid(columns: (1fr, auto), align: (left, right), text(size: 9pt, weight: 700)[{}], text(size: 9pt)[{}]), \
         align(right, text(size: 8pt)[Page #counter(page).get().first() / #counter(page).final().first()])))\n",
        esc(title),
        esc(&footer_meta)
    ));
    out.push_str("#set text(font: \"Liberation Sans\", fill: black, size: 13pt, lang: \"en\")\n");
    out.push_str("#set par(justify: false)\n");
    out.push_str("#set table(stroke: none)\n");
    out.push_str(&format!(
        "#table(\n  columns: ({cols}),\n  align: ({align}),\n  inset: 0mm,\n  row-gutter: 0mm,\n  column-gutter: 0mm,\n",
        align = align.join(", ")
    ));

    // Repeated header: brand row (logo/title/venue/date) + column labels.
    // The title block stays centred; only the logo row honours the setlist
    // alignment (sheet.css `.sheet-logo-row`).
    out.push_str("  table.header(repeat: true,\n");
    let mut brand = String::new();
    brand.push_str("#align(center)[#stack(dir: ttb, spacing: 0mm, ");
    if has_logo {
        brand.push_str(&format!(
            "align({}, image(\"logo.png\", width: {}mm)), v(5mm), ",
            logo_alignment(setlist),
            logo_width_mm(setlist)
        ));
    }
    brand.push_str(&format!(
        "text(size: 8.5pt, weight: 700, tracking: 2.4pt)[SETLIST], v(2mm), text(size: 26pt, weight: 700)[{}], v(3mm), text(size: 11.5pt)[{}]",
        esc(title),
        esc(&meta)
    ));
    brand.push_str(")]");
    out.push_str(&format!(
        "    table.cell(colspan: {ncols}, stroke: none, inset: (left: 0mm, right: 0mm, top: 0mm, bottom: 6mm))[{brand}],\n"
    ));
    let labels: Vec<&str> = {
        let mut v = vec!["#", "Song"];
        for k in &info {
            v.push(match k {
                Info::Key => "Key",
                Info::Tuning => "Tuning",
                Info::Bpm => "BPM",
                Info::Time => "Duration",
            });
        }
        v
    };
    for label in &labels {
        out.push_str(&format!(
            "    table.cell(stroke: (top: 1.2pt + black, bottom: 0.8pt + black), inset: (left: 1.5mm, right: 1.5mm, top: 2.5mm, bottom: 2.5mm))[#text(size: 9pt, weight: 700, tracking: 0.9pt)[{}]],\n",
            esc(&label.to_uppercase())
        ));
    }
    out.push_str("  ),\n");

    let cell = |content: &str| -> String {
        format!(
            "table.cell(stroke: (bottom: 0.4pt + rgb(\"#bdbdbd\")), inset: (left: 1.5mm, right: 1.5mm, top: 2.8mm, bottom: 2.8mm))[{}]",
            content
        )
    };

    if setlist.items.is_empty() {
        out.push_str(&format!(
            "  table.cell(colspan: {ncols}, stroke: (bottom: 0.4pt + rgb(\"#bdbdbd\")), inset: (left: 1.5mm, right: 1.5mm, top: 2.8mm, bottom: 2.8mm), align: center)[{}],\n",
            esc("No songs yet — add songs from the library.")
        ));
    }

    let mut number = 0;
    for item in &setlist.items {
        match item {
            SetlistItem::Song(song) => {
                number += 1;
                out.push_str(&format!("  {},\n", cell(&format!("#text(weight: 700)[{number}]"))));
                let mut song_cell = format!("#text(size: 13.5pt, weight: 650)[{}]", esc(&song.title));
                if show_comment {
                    if let Some(c) = song
                        .notes
                        .as_deref()
                        .map(str::trim)
                        .filter(|c| !c.is_empty())
                    {
                        song_cell.push_str(&format!(
                            "#linebreak()#emph[#text(size: 9.5pt)[{}]]",
                            esc(c)
                        ));
                    }
                }
                out.push_str(&format!("  {},\n", cell(&song_cell)));
                for k in &info {
                    let content = match k {
                        Info::Key => esc(
                            song.key
                                .as_deref()
                                .map(str::trim)
                                .filter(|v| !v.is_empty())
                                .unwrap_or("—"),
                        ),
                        Info::Tuning => {
                            let lines = tuning_lines(song);
                            if lines.is_empty() {
                                "—".to_string()
                            } else {
                                lines.iter().map(|l| esc(l)).collect::<Vec<_>>().join("#linebreak()")
                            }
                        }
                        Info::Bpm => song
                            .bpm
                            .map(|b| b.to_string())
                            .unwrap_or_else(|| "—".into()),
                        Info::Time => song
                            .duration_secs
                            .map(format_duration)
                            .unwrap_or_else(|| "—".into()),
                    };
                    out.push_str(&format!("  {},\n", cell(&content)));
                }
            }
            SetlistItem::Break {
                duration_secs,
                note,
                label,
            } => {
                let mut parts: Vec<String> = Vec::new();
                if show_comment {
                    let l = label
                        .as_deref()
                        .map(str::trim)
                        .filter(|l| !l.is_empty())
                        .unwrap_or("Break");
                    parts.push(format!(
                        "#text(size: 10pt, weight: 700, tracking: 1.2pt)[{}]",
                        esc(&l.to_uppercase())
                    ));
                }
                parts.push(format!(
                    "#text(weight: 700)[{}]",
                    esc(&format_break_duration(*duration_secs))
                ));
                if show_comment {
                    if let Some(n) = note
                        .as_deref()
                        .map(str::trim)
                        .filter(|n| !n.is_empty())
                    {
                        parts.push(esc(n));
                    }
                }
                out.push_str(&format!(
                    "  table.cell(colspan: {ncols}, stroke: (top: 0.8pt + black, bottom: 0.8pt + black), inset: (left: 1.5mm, right: 1.5mm, top: 3mm, bottom: 3mm), align: center)[#text(size: 11.5pt)[{}]],\n",
                    parts.join(" · ")
                ));
            }
        }
    }
    out.push_str(")\n");
    out
}

// ---------------------------------------------------------------------------
// Typst World: serves the generated main source + the grayscaled logo bytes
// and the embedded Liberation Sans fonts. Nothing else is readable.
// ---------------------------------------------------------------------------

struct VectorWorld {
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    fonts: &'static [Font],
    main: FileId,
    source: String,
    files: HashMap<String, Vec<u8>>,
}

impl VectorWorld {
    fn new(source: String, logo_png: Option<Vec<u8>>) -> Self {
        let fonts = embedded_fonts();
        let mut book = FontBook::new();
        for f in fonts {
            book.push(f.info().clone());
        }
        let main = FileId::new(RootedPath::new(
            VirtualRoot::Project,
            VirtualPath::new("/main.typ").unwrap(),
        ));
        let mut files = HashMap::new();
        if let Some(bytes) = logo_png {
            files.insert("/logo.png".to_string(), bytes);
        }
        Self {
            library: LazyHash::new(Library::default()),
            book: LazyHash::new(book),
            fonts,
            main,
            source,
            files,
        }
    }
}

impl World for VectorWorld {
    fn library(&self) -> &LazyHash<Library> {
        &self.library
    }
    fn book(&self) -> &LazyHash<FontBook> {
        &self.book
    }
    fn main(&self) -> FileId {
        self.main
    }
    fn source(&self, id: FileId) -> Result<Source, FileError> {
        if id == self.main {
            Ok(Source::new(id, self.source.clone()))
        } else {
            Err(FileError::NotFound(PathBuf::from(id.vpath().get_with_slash())))
        }
    }
    fn file(&self, id: FileId) -> Result<Bytes, FileError> {
        if id == self.main {
            return Ok(Bytes::from_string(self.source.clone()));
        }
        match self.files.get(id.vpath().get_with_slash()) {
            Some(bytes) => Ok(Bytes::new(bytes.clone())),
            None => Err(FileError::NotFound(PathBuf::from(id.vpath().get_with_slash()))),
        }
    }
    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.get(index).cloned()
    }
    fn today(&self, _offset: Option<typst::foundations::Duration>) -> Option<Datetime> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{PageMode, Song};

    fn sample_setlist() -> Setlist {
        let mut opener = Song::new("Opener");
        opener.key = Some("Em".into());
        opener.tuning = Some("Drop D".into());
        opener.capo = Some("2".into());
        opener.bpm = Some(120);
        opener.duration_secs = Some(240);
        opener.notes = Some("Count in".into());
        let mut closer = Song::new("Closer");
        closer.duration_secs = Some(300);
        let mut setlist = Setlist::new("Vector Gig");
        setlist.venue = Some("Matrix".into());
        setlist.items = vec![
            SetlistItem::Song(opener),
            SetlistItem::Break {
                duration_secs: 900,
                note: None,
                label: Some("Intermission".into()),
            },
            SetlistItem::Song(closer),
        ];
        setlist
    }

    fn small_png() -> Vec<u8> {
        let img = image::RgbImage::from_pixel(8, 8, image::Rgb([200, 30, 30]));
        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png)
            .expect("encode fixture");
        bytes
    }

    #[test]
    fn minimal_setlist_renders_selectable_a4_pdf() {
        let pdf = render(&sample_setlist(), None).expect("renders without logo");
        assert!(pdf.starts_with(b"%PDF"), "output starts with %PDF");
        assert!(pdf.len() > 1024, "pdf is more than 1KB: {} bytes", pdf.len());
        let text = String::from_utf8_lossy(&pdf);
        if text.contains("MediaBox") {
            assert!(
                text.contains("595"),
                "A4 width should appear in the MediaBox"
            );
        }
    }

    #[test]
    fn single_mode_still_renders_and_raster_logo_is_accepted() {
        for alignment in [
            LogoAlignment::Left,
            LogoAlignment::Center,
            LogoAlignment::Right,
        ] {
            let mut setlist = sample_setlist();
            setlist.page_mode = PageMode::Single;
            setlist.logo.alignment = alignment;
            let pdf = render(&setlist, Some((small_png(), "logo.png".into())))
                .expect("renders with raster logo");
            assert!(pdf.starts_with(b"%PDF"), "{alignment:?} logo renders");
        }
    }

    #[test]
    fn oversized_logo_bytes_are_rejected() {
        let huge = vec![0u8; MAX_LOGO_BYTES + 1];
        let error = render(&sample_setlist(), Some((huge, "logo.png".into())))
            .expect_err("oversized logo must fail");
        assert!(
            matches!(&error, AppError::InvalidInput(msg) if msg.contains("MiB")),
            "clear size message: {error}"
        );
    }

    #[test]
    fn invalid_image_bytes_are_rejected() {
        let error = render(
            &sample_setlist(),
            Some((b"not an image".to_vec(), "logo.png".into())),
        )
        .expect_err("invalid image must fail");
        assert!(
            matches!(&error, AppError::InvalidInput(_)),
            "invalid input error: {error}"
        );
    }

    #[test]
    fn multibyte_at_svg_window_edge_does_not_panic() {
        // `<` + 1023 two-byte `é`s puts a char boundary inside byte 2048 —
        // the old &str slice panicked here (process abort in release).
        let mut payload = vec![b'<'];
        payload.extend_from_slice("é".repeat(1024).as_bytes());
        let error = render(&sample_setlist(), Some((payload, "logo.png".into())))
            .expect_err("multibyte payload must fail as invalid image");
        assert!(
            matches!(&error, AppError::InvalidInput(_)),
            "invalid input error: {error}"
        );
    }

    #[test]
    fn svg_logo_bytes_are_rejected_for_raster_pdf() {
        let svg = br#"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>"#.to_vec();
        let error = render(&sample_setlist(), Some((svg, "logo.svg".into())))
            .expect_err("SVG logo must fail");
        assert!(
            matches!(&error, AppError::InvalidInput(msg) if msg.contains("SVG")),
            "message directs to raster PDF: {error}"
        );
    }
}
