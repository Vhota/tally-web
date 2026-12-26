import type { Env } from "./http";

/**
 * Copies a JPEG without anything that is not needed to show it. Cameras add the place, the time, the phone's
 * model and even a small copy of the picture. Returns null when the file is not a JPEG we can read.
 */
export function cleanJpeg(bytes: Uint8Array): Uint8Array | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let at = 2;
  let hasSize = false;
  let hasPicture = false;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (marker === undefined) return null;
    // The end of the picture. Whatever follows is dropped: some phones put a second picture or a video there.
    if (marker === 0xd9) {
      if (!hasSize || !hasPicture) return null;
      kept.push(new Uint8Array([0xff, 0xd9]));
      return concat(kept);
    }
    const length = (bytes[at]! << 8) | bytes[at + 1]!;
    if (!(length >= 2) || at + length > bytes.length) return null;
    const segment = bytes.subarray(at, at + length);
    at += length;
    // SOF markers hold the size. C4, C8 and CC in that range are something else.
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) hasSize = true;
    const tables = marker === 0xc4 || marker === 0xcc || marker === 0xdb || marker === 0xdd;
    // The one application segment a decoder needs: it says how the colours are stored, in 7 fixed bytes.
    const adobe = marker === 0xee && length === 14 && String.fromCharCode(...segment.subarray(2, 7)) === "Adobe";
    if (isFrame || tables || marker === 0xda || adobe) kept.push(new Uint8Array([0xff, marker]), segment);
    if (marker === 0xda) {
      if (!hasSize) return null;
      hasPicture = true;
      const start = at;
      // Inside the picture, FF is followed by 00 or a restart marker. Anything else ends it.
      while (at < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0 && bytes[at + 1] !== 0xff && !(bytes[at + 1]! >= 0xd0 && bytes[at + 1]! <= 0xd7))) at++;
      if (at >= bytes.length) return null;
      kept.push(bytes.subarray(start, at));
    }
  }
  return null;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** Runs every few minutes: photos that no result ever used are kept for 7 days, in case a phone is still trying. */
export async function cleanUp(env: Env) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM photos WHERE submission_id IS NULL AND created_at < ?").bind(new Date(now - 7 * 86_400_000).toISOString()),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(new Date(now).toISOString()),
  ]);
  await emptyTrash(env);
}

/** Deletes the files of deleted photos. Whatever fails is tried again the next time. */
export async function emptyTrash(env: Env) {
  for (let round = 0; round < 20; round++) {
    const found = await env.DB.prepare("SELECT storage_key AS key FROM photo_trash WHERE delete_after < ? LIMIT 1000").bind(new Date().toISOString()).all<{ key: string }>();
    const keys = found.results.map((row) => row.key);
    if (!keys.length) return;
    await env.PHOTOS.delete(keys);
    await env.DB.prepare("DELETE FROM photo_trash WHERE storage_key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(keys)).run();
  }
}
