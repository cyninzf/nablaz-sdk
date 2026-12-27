// Our own site's server, known by a key (POST /saved-read and GET /saved-read/<id> only). A person saves a copy on the
// site, so every visitor's save reaches the front from the site's few addresses, and a limit per address would hold them
// all as one. The site's server proves itself with SITE_KEY_HEADER; the front holds only the key's SHA-256, compares in
// constant time, and then counts by the visitor the site names in VISITOR_HEADER: 64 hex characters, a keyed hash the site
// makes, which tells the front nothing about the person. Two hashes may be set at once, for a change of key. A wrong key or
// none is a caller like any other, counted by address. x-nablaz-caller, which anyone can send (caller.ts), grants nothing.
// Neither header is logged, and the key is never sent on.

import { createHash, timingSafeEqual } from "node:crypto";

export const SITE_KEY_HEADER = "x-nablaz-site-key";
/** Also the front's own header to the reader, set only after the key was checked (packages/reader/src/api/saved-read.ts). */
export const VISITOR_HEADER = "x-nablaz-visitor";
/** One SHA-256 hash of the key, 64 lowercase hex characters, or two with a comma between them. Set as a secret. */
export const SITE_KEY_HASHES_ENV = "NABLAZ_SAVED_READ_SITE_KEY_SHA256";
export const BAD_VISITOR = `${VISITOR_HEADER} must be 64 lowercase hex characters`;
/** Every saved-read call of the site in a minute, saves and openings together: a stolen key is not a way without limits. */
export const SITE_RATE_LIMIT_PER_MIN = 600;

const HEX64 = /^[0-9a-f]{64}$/;

/** The hashes of a setting's value: none when it is not set, null when it is set and not usable. */
export function siteKeyHashes(value: string | undefined): Buffer[] | null {
  if (!value?.trim()) return [];
  const hashes = value.split(",").map((s) => s.trim());
  return hashes.length <= 2 && hashes.every((h) => HEX64.test(h)) ? hashes.map((h) => Buffer.from(h, "hex")) : null;
}

/** Whether a header's value is the site's key. Every hash is compared, whichever matches. */
export function isSiteKey(value: string | string[] | undefined, hashes: readonly Buffer[]): boolean {
  if (typeof value !== "string" || value === "") return false;
  const h = createHash("sha256").update(value, "utf8").digest();
  return hashes.map((x) => timingSafeEqual(h, x)).includes(true);
}

/** The visitor the site names, null when it names none, or "bad". */
export function visitorOf(value: string | string[] | undefined): string | null | "bad" {
  if (value === undefined) return null;
  return typeof value === "string" && HEX64.test(value) ? value : "bad";
}
