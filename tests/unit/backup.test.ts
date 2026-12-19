import { describe, expect, it } from "vitest";

import {
  BACKUP_SCHEMA_VERSION,
  createBackupEnvelope,
  decodeBackupLogo,
  parseBackupEnvelope,
  referencedLogoFileNames,
  type BackupRecords,
} from "../../src/backup";

const records: BackupRecords = {
  artists: [
    {
      id: "artist-1",
      name: "Band",
      logo: { file_name: "band.png", width_mm: 40, alignment: "Center" },
    },
  ],
  songs: [
    {
      id: "song-1",
      title: "Opener",
      artist: "Band",
      artist_id: "artist-1",
      bpm: null,
      key: null,
      tuning: null,
      capo: null,
      duration_secs: null,
      notes: null,
    },
  ],
  setlists: [
    {
      id: "setlist-1",
      title: "Gig",
      venue: null,
      date: null,
      items: [],
      logo: { file_name: "band.png", width_mm: 40, alignment: "Center" },
      sheet_options: {
        show_key: true,
        show_tuning: true,
        show_tempo: true,
        show_duration: true,
        show_comment: true,
      },
      page_mode: "Single",
      target_runtime_secs: null,
      artist_id: "artist-1",
      created_at: "2026-11-17T10:00:00.000Z",
      updated_at: "2026-11-17T10:00:00.000Z",
    },
  ],
};

const now = new Date("2026-11-17T10:00:00.000Z");

describe("backup envelope logos", () => {
  it("round-trips schema 2 with embedded logos", () => {
    expect(BACKUP_SCHEMA_VERSION).toBe(2);
    const envelope = createBackupEnvelope(records, { "band.png": "aGk=" }, now);
    expect(envelope.schema_version).toBe(2);

    const parsed = parseBackupEnvelope(JSON.stringify(envelope));
    expect(parsed.envelope.schema_version).toBe(2);
    expect(parsed.envelope.logos).toEqual({ "band.png": "aGk=" });
    expect(parsed.skipped).toEqual([]);
    expect(parsed.skippedLogos).toEqual([]);
    expect(referencedLogoFileNames(records)).toEqual(["band.png"]);
  });

  it("parses schema 1 files with empty logos", () => {
    const v1 = JSON.stringify({
      schema_version: 1,
      exported_at: "2026-11-17T10:00:00.000Z",
      artists: records.artists,
      songs: records.songs,
      setlists: records.setlists,
    });
    const parsed = parseBackupEnvelope(v1);
    expect(parsed.envelope.schema_version).toBe(1);
    expect(parsed.envelope.logos).toEqual({});
    expect(parsed.skippedLogos).toEqual([]);
  });

  it("skips invalid and oversized logo entries with reasons", () => {
    const oversized = "AAAA".repeat(1_747_627); // 5 MiB + 1 decoded byte
    const parsed = parseBackupEnvelope(
      JSON.stringify({
        schema_version: 2,
        exported_at: "2026-11-17T10:00:00.000Z",
        artists: records.artists,
        songs: records.songs,
        setlists: records.setlists,
        logos: {
          "band.png": "aGk=",
          "../evil.png": "aGk=",
          "bad.png": "not base64!",
          "huge.png": oversized,
          "number.png": 42,
        },
      }),
    );
    expect(parsed.envelope.logos).toEqual({ "band.png": "aGk=" });
    expect(parsed.skippedLogos).toHaveLength(4);
    expect(parsed.skippedLogos.some((entry) => entry.includes("../evil.png"))).toBe(true);
    expect(parsed.skippedLogos.some((entry) => entry.includes("bad.png"))).toBe(true);
    expect(parsed.skippedLogos.some((entry) => entry.includes("huge.png"))).toBe(true);
    expect(parsed.skippedLogos.some((entry) => entry.includes("number.png"))).toBe(true);
  });

  it("rejects schema versions newer than supported", () => {
    const v3 = JSON.stringify({
      schema_version: 3,
      exported_at: "2026-11-17T10:00:00.000Z",
      artists: [],
      songs: [],
      setlists: [],
      logos: {},
    });
    expect(() => parseBackupEnvelope(v3)).toThrow(/Update StageSheet/);
  });

  it("strictly decodes base64 logos", () => {
    expect([...decodeBackupLogo("aGk=")]).toEqual([104, 105]);
    expect(() => decodeBackupLogo("aGk")).toThrow(/invalid base64/);
    expect(() => decodeBackupLogo("aG k=")).toThrow(/invalid base64/);
    expect(() => decodeBackupLogo("")).toThrow(/invalid base64/);
  });
});
