// Issue #4 spike: render a representative StageSheet setlist to a
// selectable-text A4 PDF with typst + typst-pdf, mirroring the sheet rules in
// SKILL.md ("Sheet markup and CSS", "Export"), `src/sheet.ts` and
// `src/exporter.ts`. Standalone spike crate: nothing here is app code.

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Instant;

use typst::diag::FileError;
use typst::foundations::{Bytes, Datetime};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_layout::PagedDocument;

// ---------------------------------------------------------------------------
// Sample data (mirrors the Song / SetlistItem / Setlist shapes in types.ts)
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct Song {
    title: &'static str,
    key: Option<&'static str>,
    tuning: Option<&'static str>,
    capo: Option<&'static str>,
    bpm: Option<u16>,
    duration_secs: Option<u32>,
    comment: Option<&'static str>,
}

fn s(title: &'static str) -> Song {
    Song {
        title,
        key: None,
        tuning: None,
        capo: None,
        bpm: None,
        duration_secs: None,
        comment: None,
    }
}

#[derive(Clone)]
enum Item {
    Song(Song),
    Break {
        label: Option<&'static str>,
        duration_secs: u32,
        note: Option<&'static str>,
    },
}

impl Item {
    fn secs(&self) -> u32 {
        match self {
            Item::Song(song) => song.duration_secs.unwrap_or(0),
            Item::Break { duration_secs, .. } => *duration_secs,
        }
    }
}

struct Sample {
    file: &'static str,
    title: &'static str,
    venue: Option<&'static str>,
    date: Option<&'static str>,
    logo_width_mm: u32,
    items: Vec<Item>,
}

fn short_sample() -> Sample {
    let mut a = s("Opening Number");
    a.key = Some("G");
    a.bpm = Some(120);
    a.duration_secs = Some(204);
    a.comment = Some("Count-in loud");
    let mut b = s("Second Tune");
    b.key = Some("Am");
    b.tuning = Some("Drop D");
    b.capo = Some("2");
    b.bpm = Some(98);
    b.duration_secs = Some(245);
    let mut c = s("Quiet Ballad");
    c.key = Some("C");
    c.capo = Some("3");
    c.bpm = Some(72);
    c.duration_secs = Some(310);
    let mut d = s("Mid-Tempo Groove");
    d.key = Some("D");
    d.bpm = Some(115);
    d.duration_secs = Some(227);
    let mut e = s("Comeback Song");
    e.key = Some("E");
    e.bpm = Some(132);
    e.duration_secs = Some(185);
    let mut f = s("Slow Waltz");
    f.key = Some("Bb");
    f.bpm = Some(90);
    f.duration_secs = Some(280);
    let mut g = s("Favourite Cover");
    g.key = Some("F");
    g.tuning = Some("Open G");
    g.bpm = Some(108);
    g.duration_secs = Some(252);
    let mut h = s("Closing Anthem");
    h.key = Some("G");
    h.bpm = Some(140);
    h.duration_secs = Some(301);
    h.comment = Some("Big finish, no repeat");
    Sample {
        file: "short",
        title: "Friday Night at The Example Hall",
        venue: Some("Example Hall, Berlin"),
        date: Some("19 Dec 2026"),
        logo_width_mm: 32,
        items: vec![
            Item::Song(a),
            Item::Song(b),
            Item::Song(c),
            Item::Song(d),
            Item::Break {
                label: Some("Intermission"),
                duration_secs: 900,
                note: Some("Merch and drinks"),
            },
            Item::Song(e),
            Item::Song(f),
            Item::Song(g),
            Item::Song(h),
        ],
    }
}

fn long_sample() -> Sample {
    // (title, key, tuning, capo, bpm, duration_secs, comment)
    let rows: [(&str, Option<&str>, Option<&str>, Option<&str>, Option<u16>, Option<u32>, Option<&str>); 25] = [
        ("Festival Opener", Some("A"), None, None, Some(128), Some(220), Some("Cold open, no intro tape")),
        ("Highway Signal", Some("E"), None, None, Some(142), Some(195), None),
        ("Paper Moon Rising", Some("C"), Some("Open C"), None, Some(96), Some(268), None),
        ("County Line Fever", Some("D"), None, Some("2"), Some(134), Some(210), Some("Watch the bridge tempo")),
        ("Slow Parade", Some("G"), None, None, Some(84), Some(315), None),
        ("Neon Weather", Some("Am"), Some("Drop D"), None, Some(110), Some(242), None),
        ("A Quite Long Song Title That Wraps Across The Narrow Song Column On The Printed Sheet", Some("F"), None, None, Some(118), Some(260), Some("Long titles must not split the row")),
        ("Train to the Coast", Some("G"), None, None, Some(126), Some(233), None),
        ("Halfway House Blues", Some("Bb"), None, Some("1"), Some(92), Some(289), None),
        ("Signal Fires", Some("Em"), None, None, Some(138), Some(201), None),
        ("The Night Ferry", Some("D"), Some("Drop C"), None, Some(88), Some(330), None),
        ("Encore Weather Report", Some("A"), None, None, None, Some(215), Some("BPM not set yet")),
        ("Second Half Kickoff", Some("E"), None, None, Some(144), Some(188), None),
        ("Valley of Static", Some("C"), None, Some("5"), Some(102), Some(257), None),
        ("June Photographs", Some("G"), None, None, Some(112), Some(224), Some("Request dedication")),
        ("Graveyard Shift Waltz", Some("Am"), None, None, Some(90), Some(298), None),
        ("Rooftop Anthem", Some("D"), Some("Open D"), None, Some(136), Some(209), None),
        ("Last Bus Home", Some("F"), None, None, Some(120), Some(246), None),
        ("Harbour Lights", Some("Bb"), None, None, Some(98), None, None),
        ("Paper Boats", Some("C"), None, None, Some(106), Some(238), None),
        ("Midnight Mile", Some("G"), Some("Drop D"), Some("2"), Some(130), Some(217), Some("Stacked tuning and capo")),
        ("The Long Way Round", Some("E"), None, None, Some(140), Some(202), None),
        ("Wintering", Some("Em"), None, None, Some(80), Some(341), None),
        ("Comeback Weather", Some("A"), None, None, Some(124), Some(229), None),
        ("Final Static", Some("G"), None, None, Some(150), Some(265), Some("Big finish")),
    ];
    let mut items: Vec<Item> = Vec::new();
    for (i, (title, key, tuning, capo, bpm, dur, comment)) in rows.iter().enumerate() {
        let (title, key, tuning, capo, bpm, dur, comment) =
            (*title, *key, *tuning, *capo, *bpm, *dur, *comment);
        items.push(Item::Song(Song {
            title,
            key,
            tuning,
            capo,
            bpm,
            duration_secs: dur,
            comment,
        }));
        if i == 11 {
            items.push(Item::Break {
                label: Some("Dinner"),
                duration_secs: 1800,
                note: Some("Food order at 19:00"),
            });
        }
        if i == 18 {
            items.push(Item::Break {
                label: Some("Intermission"),
                duration_secs: 900,
                note: None,
            });
        }
    }
    Sample {
        file: "long",
        title: "Festival Weekend — Saturday Night",
        venue: Some("Open Air Stage, Example Park"),
        date: Some("20 Dec 2026"),
        logo_width_mm: 32,
        items,
    }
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

fn format_runtime(total_secs: u32) -> String {
    let minutes = (total_secs as f64 / 60.0).round() as u32;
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

fn format_capo(capo: Option<&str>) -> Option<String> {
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
    if let Some(t) = song.tuning.map(str::trim).filter(|t| !t.is_empty()) {
        lines.push(t.to_string());
    }
    if let Some(c) = format_capo(song.capo) {
        lines.push(c);
    }
    lines
}

/// `setlistShowsTuningColumn`: toggle on AND at least one song has tuning/capo.
fn shows_tuning_column(items: &[Item], show_tuning: bool) -> bool {
    show_tuning
        && items.iter().any(|item| {
            matches!(item, Item::Song(song)
                if song.tuning.is_some_and(|t| !t.trim().is_empty())
                    || song.capo.is_some_and(|c| !c.trim().is_empty()))
        })
}

// ---------------------------------------------------------------------------
// Column preset — mirrors `sheetTableClass` in sheet.ts + app.css widths.
// Canonical order: #, Song, then visible info columns (Key, Tuning, BPM,
// Duration). Every preset sums to 100%; the <colgroup> is the only width
// source in the app, here the Typst table `columns` list plays that role.
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq)]
enum Info {
    Key,
    Tuning,
    Bpm,
    Time,
}

fn info_widths(info: &[Info]) -> Vec<f64> {
    // Returns widths for [#, Song, ...info] in canonical order. The preset
    // lists already include the # and Song widths; wherever the app.css
    // preset gives every narrow info column the same width (all arms here),
    // the list is valid for any info subset of that size in canonical order.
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
                // `.cols-5` anchor (7/55/10/10/18), narrow columns interchangeable.
                vec![7.0, 55.0, 10.0, 10.0, 18.0]
            } else {
                vec![7.0, 63.0, 10.0, 10.0, 10.0]
            }
        }
        _ => vec![6.0, 50.0, 9.0, 10.0, 9.0, 16.0], // `.cols-5-tuning`, all four info columns
    }
}

// NOTE: the preset above is only exercised with all four info columns on in
// this spike (Key+Tuning+BPM+Duration => 6/50/9/10/9/16). The other arms
// document the mirror of sheet.ts `sheetTableClass` for a future integration.

// ---------------------------------------------------------------------------
// Typst source generation
// ---------------------------------------------------------------------------

/// Escape user text for Typst markup content (not code strings).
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

fn build_source(sample: &Sample) -> String {
    let show_key = true;
    let show_tuning = true;
    let show_tempo = true;
    let show_duration = true;
    let show_comment = true;

    let has_tuning = shows_tuning_column(&sample.items, show_tuning);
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

    let song_count = sample
        .items
        .iter()
        .filter(|i| matches!(i, Item::Song(_)))
        .count();
    let total_secs: u32 = sample.items.iter().map(Item::secs).sum();
    let footer_meta = format!(
        "{} {} · {} · StageSheet",
        song_count,
        if song_count == 1 { "song" } else { "songs" },
        format_runtime(total_secs)
    );
    let meta_parts: Vec<&str> = [sample.venue, sample.date]
        .into_iter()
        .flatten()
        .filter(|p| !p.trim().is_empty())
        .collect();
    let meta = meta_parts.join(" · ");

    let mut out = String::new();
    // Page: A4 portrait, black on white. Margins mirror print.css
    // `@page { margin: 13mm 12mm }`, except the bottom is widened to 20mm so
    // the pinned footer (sheet footer + "Page N / M", which the raster
    // exporter composites/stamps) fits inside Typst's footer area.
    out.push_str(&format!(
        "#set page(paper: \"a4\", margin: (top: 13mm, bottom: 20mm, left: 12mm, right: 12mm), \
         footer: context stack(dir: ttb, spacing: 2mm, \
         line(length: 100%, stroke: 0.8pt), \
         grid(columns: (1fr, auto), align: (left, right), text(size: 9pt, weight: 700)[{}], text(size: 9pt)[{}]), \
         align(right, text(size: 8pt)[Page #counter(page).get().first() / #counter(page).final().first()])))\n",
        esc(sample.title),
        esc(&footer_meta)
    ));
    // Sheet font chain in app.css: "Helvetica Neue", Helvetica, Arial,
    // "Liberation Sans", sans-serif -> Liberation Sans here.
    out.push_str("#set text(font: \"Liberation Sans\", fill: black, size: 13pt, lang: \"en\")\n");
    out.push_str("#set par(justify: false)\n");
    out.push_str("#set table(stroke: none)\n");
    out.push_str(&format!(
        "#table(\n  columns: ({cols}),\n  align: ({align}),\n  inset: 0mm,\n  row-gutter: 0mm,\n  column-gutter: 0mm,\n",
        align = align.join(", ")
    ));

    // Repeated header: brand row (logo/title/venue/date) + column labels,
    // mirroring the cloned per-frame header in pages.ts / the raster
    // compositor in exporter.ts (thead repeats on every page).
    out.push_str("  table.header(repeat: true,\n");
    out.push_str(&format!(
        "    table.cell(colspan: {ncols}, stroke: none, inset: (left: 0mm, right: 0mm, top: 0mm, bottom: 6mm))[#align(center)[#stack(dir: ttb, spacing: 0mm, image(\"logo.png\", width: {}mm), v(5mm), text(size: 8.5pt, weight: 700, tracking: 2.4pt)[SETLIST], v(2mm), text(size: 26pt, weight: 700)[{}], v(3mm), text(size: 11.5pt)[{}])]],\n",
        sample.logo_width_mm,
        esc(sample.title),
        esc(&meta)
    ));
    let labels: Vec<(&str, bool)> = {
        let mut v = vec![("#", true), ("Song", false)];
        for k in &info {
            v.push(match k {
                Info::Key => ("Key", true),
                Info::Tuning => ("Tuning", true),
                Info::Bpm => ("BPM", true),
                Info::Time => ("Duration", true),
            });
        }
        v
    };
    for (label, _) in &labels {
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

    let mut number = 0;
    for item in &sample.items {
        match item {
            Item::Song(song) => {
                number += 1;
                out.push_str(&format!("  {},\n", cell(&format!("#text(weight: 700)[{number}]"))));
                let mut song_cell = format!("#text(size: 13.5pt, weight: 650)[{}]", esc(song.title));
                if show_comment {
                    if let Some(c) = song.comment.map(str::trim).filter(|c| !c.is_empty()) {
                        song_cell.push_str(&format!(
                            "#linebreak()#emph[#text(size: 9.5pt)[{}]]",
                            esc(c)
                        ));
                    }
                }
                out.push_str(&format!("  {},\n", cell(&song_cell)));
                for k in &info {
                    let content = match k {
                        Info::Key => esc(song
                            .key
                            .map(str::trim)
                            .filter(|v| !v.is_empty())
                            .unwrap_or("—")),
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
            Item::Break {
                label,
                duration_secs,
                note,
            } => {
                // Duration always renders; label/comment gated by show_comment.
                let mut parts: Vec<String> = Vec::new();
                if show_comment {
                    let l = label.map(str::trim).filter(|l| !l.is_empty()).unwrap_or("Break");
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
                    if let Some(n) = note.map(str::trim).filter(|n| !n.is_empty()) {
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
// Typst World: serves the generated main source + the embedded logo bytes,
// and the fonts found on this system (Liberation Sans is the sheet font).
// ---------------------------------------------------------------------------

struct SpikeWorld {
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    fonts: Vec<Font>,
    main: FileId,
    source: String,
    files: HashMap<String, Vec<u8>>,
}

impl SpikeWorld {
    fn new(source: String, logo: Vec<u8>, fonts: Vec<Font>) -> Self {
        let mut book = FontBook::new();
        for f in &fonts {
            book.push(f.info().clone());
        }
        let main = FileId::new(RootedPath::new(
            VirtualRoot::Project,
            VirtualPath::new("/main.typ").unwrap(),
        ));
        let mut files = HashMap::new();
        files.insert("/logo.png".to_string(), logo);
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

impl World for SpikeWorld {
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

fn grayscale_png(bytes: &[u8]) -> Vec<u8> {
    use std::io::Cursor;
    let img = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .expect("logo format")
        .decode()
        .expect("logo decode");
    // LumaAlpha (not Luma8): transparent logo pixels must stay transparent —
    // plain luma conversion turns them black (CSS grayscale preserves alpha).
    let gray = image::DynamicImage::ImageLumaA8(img.to_luma_alpha8());
    let mut out = Cursor::new(Vec::new());
    gray.write_to(&mut out, image::ImageFormat::Png)
        .expect("logo re-encode");
    out.into_inner()
}

fn load_fonts() -> Vec<Font> {
    // Spike-local stand-in for a real font search: the sheet's font chain
    // ends at Liberation Sans on Linux; DejaVu Sans is the fallback family.
    // A product integration would need to bundle/embed fonts (risk noted in
    // the README) — the app currently has no font files of its own.
    let candidates = [
        "/usr/share/fonts/liberation/LiberationSans-Regular.ttf",
        "/usr/share/fonts/liberation/LiberationSans-Bold.ttf",
        "/usr/share/fonts/liberation/LiberationSans-Italic.ttf",
        "/usr/share/fonts/liberation/LiberationSans-BoldItalic.ttf",
        "/usr/share/fonts/TTF/DejaVuSans.ttf",
        "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/TTF/DejaVuSans-Oblique.ttf",
        "/usr/share/fonts/TTF/DejaVuSans-BoldOblique.ttf",
    ];
    let mut fonts = Vec::new();
    for path in candidates {
        if let Ok(data) = std::fs::read(path) {
            for font in Font::iter(Bytes::new(data)) {
                fonts.push(font);
            }
        }
    }
    fonts
}

fn render(sample: &Sample, logo: &[u8], fonts: &[Font]) {
    let source = build_source(sample);
    let typ_path = format!("out/{}.typ", sample.file);
    std::fs::write(&typ_path, &source).expect("write .typ");
    let world = SpikeWorld::new(source, logo.to_vec(), fonts.to_vec());
    let t = Instant::now();
    let warned = typst::compile::<PagedDocument>(&world);
    let compile_elapsed = t.elapsed();
    if !warned.warnings.is_empty() {
        println!("{}: {} warning(s)", sample.file, warned.warnings.len());
        for w in &warned.warnings {
            println!("  warning: {w:?}");
        }
    }
    let document = match warned.output {
        Ok(d) => d,
        Err(errors) => {
            eprintln!("{}: compile failed:", sample.file);
            for e in &errors {
                eprintln!("  error: {e:?}");
            }
            std::process::exit(1);
        }
    };
    let t2 = Instant::now();
    let bytes = typst_pdf::pdf(&document, &typst_pdf::PdfOptions::default())
        .unwrap_or_else(|e| panic!("{}: pdf export failed: {e:?}", sample.file));
    let pdf_elapsed = t2.elapsed();
    let path = format!("out/{}.pdf", sample.file);
    std::fs::write(&path, &bytes).expect("write pdf");
    println!(
        "{}: {} pages, {} bytes, compile {:?}, pdf {:?}, total {:?} -> {}",
        sample.file,
        document.pages().len(),
        bytes.len(),
        compile_elapsed,
        pdf_elapsed,
        compile_elapsed + pdf_elapsed,
        path
    );
}

fn main() {
    let fonts = load_fonts();
    assert!(!fonts.is_empty(), "no fonts found in candidate paths");
    let families: Vec<&str> = fonts.iter().map(|f| f.info().family.as_str()).collect();
    println!("fonts loaded: {} (families: {:?})", fonts.len(), families);
    let logo = std::fs::read("assets/logo.png").expect("assets/logo.png");
    // The app forces logos to grayscale for print/export (`.print-safe`).
    // Typst's image() has no grayscale filter, so the bytes must be converted
    // before they reach the World — same `image` crate stagesheet-core uses.
    let logo = grayscale_png(&logo);
    println!("logo grayscaled: {} bytes served to typst", logo.len());
    std::fs::create_dir_all("out").unwrap();
    for sample in [short_sample(), long_sample()] {
        render(&sample, &logo, &fonts);
    }
}
