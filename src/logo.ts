/** Reads stored logos from `<appDataDir>/stagesheet/logos/`. */

import { appDataDir, join } from "@tauri-apps/api/path";
import { readFile } from "@tauri-apps/plugin-fs";

const MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
};

const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Plain stored file name only: no separators, traversal, or leading dot. */
export function isPlainLogoFileName(fileName: string): boolean {
  return SAFE_FILE_NAME.test(fileName) && !fileName.includes("..");
}

interface StoredLogo {
  bytes: Uint8Array<ArrayBuffer>;
  type: string;
}

/** Reads the stored bytes through the existing scoped fs capability. */
async function readStoredLogo(fileName: string): Promise<StoredLogo> {
  if (!isPlainLogoFileName(fileName)) {
    throw new Error("invalid stored logo file name");
  }

  const dataDir = await appDataDir();
  const path = await join(dataDir, "stagesheet", "logos", fileName);
  const bytes = await readFile(path);
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  const type = MIME_TYPES[extension] ?? "application/octet-stream";
  return { bytes, type };
}

/** Stored bytes for backup embedding; same plain-name and scoped-read rules. */
export async function storedLogoBytes(fileName: string): Promise<Uint8Array<ArrayBuffer>> {
  const { bytes } = await readStoredLogo(fileName);
  return bytes;
}

/** Blob URL for the live preview (never used by the raster exporter). */
export async function storedLogoUrl(fileName: string): Promise<string> {
  const { bytes, type } = await readStoredLogo(fileName);
  return URL.createObjectURL(new Blob([bytes], { type }));
}

/**
 * `data:` URL for export only.
 *
 * `html-to-image` fetches an `<img>` source while cloning the sheet. A blob URL
 * is blocked by the production `connect-src` and was unreliable even when
 * allowed, so the exporter hands it the same stored bytes as a data URL. This
 * does not widen the fs capability or the CSP: the image is already loaded via
 * the scoped `readFile` call above.
 */
export async function storedLogoDataUrl(fileName: string): Promise<string> {
  const { bytes, type } = await readStoredLogo(fileName);
  return `data:${type};base64,${bytesToBase64(bytes)}`;
}

/** Chunked `btoa`; the backend caps logos at 5 MiB. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}
