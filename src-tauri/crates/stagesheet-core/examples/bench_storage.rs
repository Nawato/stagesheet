//! Measurement-only storage benchmark (issue #8, step 1: measure first).
//!
//! This example is NOT product code and changes no storage behaviour. It
//! seeds a throwaway temp directory with realistic JSON files (written
//! directly, not through `save_*`, to avoid O(n^2) whole-file rewrites while
//! seeding) and times the real `Storage` paths a user feels interactively:
//! `list_songs` (full parse of `songs.json`), `save_song` (whole-file
//! rewrite, parse + pretty-print + fsync + rename), and `list_setlists`
//! (one file per setlist). Each run uses a fresh `Storage` so nothing is
//! cached between runs — `Storage` itself keeps no cache, every call
//! re-reads the file(s) from disk (the OS page cache still applies).
//!
//! Run it from `src-tauri/` and record the raw numbers it prints:
//!
//! ```text
//! cargo run --release -p stagesheet-core --example bench_storage
//! ```
//!
//! `--release` matters: debug numbers are not representative. The median
//! of [`RUNS`] runs is reported per operation next to every individual
//! run and the on-disk file sizes, so results stay comparable across
//! machines without trusting a single sample.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use stagesheet_core::models::{Setlist, SetlistItem, Song};
use stagesheet_core::storage::Storage;
use uuid::Uuid;

/// Repetitions per timed operation; the median is the reported number.
const RUNS: usize = 7;
/// Library sizes to measure (the current file-per-collection risk in
/// `docs/plans/development-plan.md` is `songs.json` past ~1000 songs).
const SONG_COUNTS: [usize; 2] = [1_000, 10_000];
/// Setlists are one file each, so listing cost scales with file count.
const SETLIST_COUNT: usize = 100;
/// Songs per seeded setlist (a typical gig running order).
const SETLIST_SONGS: usize = 15;

fn bench_songs(count: usize) -> Vec<Song> {
    let artist_id = Uuid::from_u128(0x5150_0000_0000_0000_0000_0000_0000_0001);
    (0..count)
        .map(|i| Song {
            id: Uuid::from_u128(i as u128 + 1),
            title: format!("Song {i:05}"),
            artist: Some("The Band".into()),
            artist_id: Some(artist_id),
            bpm: Some(90 + (i % 80) as u16),
            key: Some(["Am", "Em", "G", "D"][i % 4].into()),
            tuning: (i % 3 == 0).then(|| "Drop D".into()),
            capo: (i % 5 == 0).then(|| "2".into()),
            duration_secs: Some(150 + (i % 240) as u32),
            notes: (i % 4 == 0).then(|| "Count in from the drums".into()),
        })
        .collect()
}

fn median(mut durations: Vec<Duration>) -> Duration {
    durations.sort();
    durations[durations.len() / 2]
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1_000.0
}

fn report(label: &str, durations: &[Duration]) {
    let runs: Vec<String> = durations.iter().map(|d| format!("{:.3}", ms(*d))).collect();
    println!(
        "  {label}: median {:.3} ms (runs ms: {})",
        ms(median(durations.to_vec())),
        runs.join(", ")
    );
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let profile = if cfg!(debug_assertions) {
        "debug"
    } else {
        "release"
    };
    println!("bench_storage: profile={profile}, runs={RUNS} per operation, median reported");

    for &count in &SONG_COUNTS {
        let dir = tempfile::tempdir().expect("temp dir");
        let root: PathBuf = dir.path().join("stagesheet");
        std::fs::create_dir_all(&root).expect("create root");
        let seeded = bench_songs(count);
        // Seed by writing JSON directly: storage writes pretty JSON too, so
        // the file size/shape matches what `save_song` produces, without
        // paying a whole-file rewrite per seeded song.
        let songs_path = root.join("songs.json");
        std::fs::write(
            &songs_path,
            serde_json::to_vec_pretty(&seeded).expect("serialize seed"),
        )
        .expect("write seed");
        let file_bytes = std::fs::metadata(&songs_path).expect("seed size").len();
        println!("songs={count} songs.json_bytes={file_bytes}");

        let mut lists = Vec::with_capacity(RUNS);
        for _ in 0..RUNS {
            let storage = Storage::new(root.clone());
            let start = Instant::now();
            let songs = storage.list_songs().await.expect("list_songs");
            lists.push(start.elapsed());
            assert_eq!(songs.len(), count, "seeded library must parse fully");
        }
        report("list_songs", &lists);

        let mut saves = Vec::with_capacity(RUNS);
        for run in 0..RUNS {
            let storage = Storage::new(root.clone());
            let mut edited = seeded[0].clone();
            edited.notes = Some(format!("bench save {run}"));
            let start = Instant::now();
            storage.save_song(&edited, false).await.expect("save_song");
            saves.push(start.elapsed());
        }
        report("save_song (one record)", &saves);
        assert_eq!(
            Storage::new(root.clone())
                .list_songs()
                .await
                .expect("list after saves")
                .len(),
            count,
            "saves must upsert, not duplicate"
        );
    }

    // Setlists: one JSON file per setlist under setlists/<uuid>.json.
    let dir = tempfile::tempdir().expect("temp dir");
    let root: PathBuf = dir.path().join("stagesheet");
    let setlists_dir = root.join("setlists");
    std::fs::create_dir_all(&setlists_dir).expect("create setlists dir");
    let pool = bench_songs(SETLIST_SONGS * 2);
    let artist_id = pool[0].artist_id;
    let mut total_bytes = 0u64;
    for i in 0..SETLIST_COUNT {
        let mut setlist = Setlist::new(format!("Gig {i:03}"));
        setlist.artist_id = artist_id;
        setlist.items = (0..SETLIST_SONGS)
            .map(|j| SetlistItem::Song(pool[(i + j) % pool.len()].clone()))
            .collect();
        setlist.items.push(SetlistItem::Break {
            duration_secs: 600,
            note: Some("Intermission".into()),
            label: Some("Break".into()),
        });
        let path = setlists_dir.join(format!("{}.json", setlist.id));
        let bytes = serde_json::to_vec_pretty(&setlist).expect("serialize setlist");
        total_bytes += bytes.len() as u64;
        std::fs::write(&path, bytes).expect("write setlist");
    }
    println!("setlists={SETLIST_COUNT} setlists_total_bytes={total_bytes}");

    let mut lists = Vec::with_capacity(RUNS);
    for _ in 0..RUNS {
        let storage = Storage::new(root.clone());
        let start = Instant::now();
        let setlists = storage.list_setlists().await.expect("list_setlists");
        lists.push(start.elapsed());
        assert_eq!(
            setlists.len(),
            SETLIST_COUNT,
            "seeded setlists must parse fully"
        );
    }
    report("list_setlists", &lists);
}
