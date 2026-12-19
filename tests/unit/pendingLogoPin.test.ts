import { describe, expect, it } from "vitest";

import {
  PENDING_LOGO_PIN_KEY,
  clearPendingLogoPin,
  readPendingLogoPins,
  writePendingLogoPins,
} from "../../src/pendingLogoPin";
import type { PendingArtistLogoPin, PendingLogoPinStorage } from "../../src/pendingLogoPin";

const record: PendingArtistLogoPin = {
  artistId: "artist-1",
  oldFileName: "old-logo.png",
  targetIds: ["setlist-1", "setlist-2"],
};
const otherRecord: PendingArtistLogoPin = {
  artistId: "artist-2",
  oldFileName: "older-logo.jpg",
  targetIds: ["setlist-3"],
};
const updatedRecord: PendingArtistLogoPin = {
  artistId: "artist-1",
  oldFileName: "newer-logo.png",
  targetIds: ["setlist-9"],
};

function memoryStorage(initial?: string): PendingLogoPinStorage & { value: string | null } {
  const storage = {
    value: initial ?? null,
    getItem: () => storage.value,
    setItem: (_key: string, value: string) => {
      storage.value = value;
    },
    removeItem: () => {
      storage.value = null;
    },
  };
  return storage;
}

const throwingStorage: PendingLogoPinStorage = {
  getItem: () => {
    throw new Error("unavailable");
  },
  setItem: () => {
    throw new Error("unavailable");
  },
  removeItem: () => {
    throw new Error("unavailable");
  },
};

/** Records keyed by artistId, for order-insensitive comparisons. */
function byArtist(records: PendingArtistLogoPin[]): Record<string, PendingArtistLogoPin> {
  return Object.fromEntries(records.map((entry) => [entry.artistId, entry]));
}

describe("readPendingLogoPins / writePendingLogoPins / clearPendingLogoPin", () => {
  it("round-trips multiple records under the stagesheet.pendingLogoPin key", () => {
    const keys: string[] = [];
    const store = memoryStorage();
    const storage: PendingLogoPinStorage = {
      getItem: (key) => {
        keys.push(key);
        return store.getItem(key);
      },
      setItem: (key, value) => {
        keys.push(key);
        store.setItem(key, value);
      },
      removeItem: (key) => {
        keys.push(key);
        store.removeItem(key);
      },
    };

    writePendingLogoPins([record, otherRecord], storage);
    expect(JSON.parse(store.value ?? "")).toEqual([record, otherRecord]);
    expect(byArtist(readPendingLogoPins(storage))).toEqual(byArtist([record, otherRecord]));
    clearPendingLogoPin(storage);
    expect(store.value).toBeNull();
    expect(readPendingLogoPins(storage)).toEqual([]);
    expect(PENDING_LOGO_PIN_KEY).toBe("stagesheet.pendingLogoPin");
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys)).toEqual(new Set([PENDING_LOGO_PIN_KEY]));
  });

  it("dedupes by artistId with the last record winning, on write and read", () => {
    const store = memoryStorage();
    writePendingLogoPins([record, otherRecord, updatedRecord], store);
    expect(byArtist(readPendingLogoPins(store))).toEqual(
      byArtist([updatedRecord, otherRecord]),
    );

    const raw = memoryStorage(JSON.stringify([record, updatedRecord, otherRecord]));
    expect(byArtist(readPendingLogoPins(raw))).toEqual(byArtist([updatedRecord, otherRecord]));
  });

  it("drops invalid entries individually and keeps the valid ones", () => {
    const invalid: unknown[] = [
      null,
      "x",
      42,
      { ...otherRecord, artistId: "" },
      { ...otherRecord, artistId: 1 },
      { ...otherRecord, oldFileName: "../evil.png" },
      { ...otherRecord, oldFileName: "a..png" },
      { ...otherRecord, oldFileName: "dir/logo.png" },
      { ...otherRecord, targetIds: "setlist-3" },
      { ...otherRecord, targetIds: [""] },
      { ...otherRecord, targetIds: [] },
    ];
    const storage = memoryStorage(JSON.stringify([record, ...invalid, otherRecord]));
    const before = storage.value;
    expect(byArtist(readPendingLogoPins(storage))).toEqual(byArtist([record, otherRecord]));
    // Partially valid storage is left in place; only wholly corrupt clears.
    expect(storage.value).toBe(before);
  });

  it("treats missing content and an empty array as no records", () => {
    expect(readPendingLogoPins(memoryStorage())).toEqual([]);
    expect(readPendingLogoPins(memoryStorage("[]"))).toEqual([]);
  });

  it("reads wholly corrupt or non-array JSON as empty and clears it", () => {
    for (const raw of ["{corrupt", "not json", "", '"x"', "42", "null", JSON.stringify(record)]) {
      const storage = memoryStorage(raw);
      expect(readPendingLogoPins(storage), raw).toEqual([]);
      expect(storage.value, raw).toBeNull();
    }
  });

  it("tolerates storage that throws on every access", () => {
    expect(() => {
      expect(readPendingLogoPins(throwingStorage)).toEqual([]);
      writePendingLogoPins([record], throwingStorage);
      clearPendingLogoPin(throwingStorage);
    }).not.toThrow();
  });

  it("defaults safely when localStorage is unavailable (node test env)", () => {
    expect(() => {
      expect(readPendingLogoPins()).toEqual([]);
      writePendingLogoPins([record]);
      clearPendingLogoPin();
    }).not.toThrow();
  });
});
