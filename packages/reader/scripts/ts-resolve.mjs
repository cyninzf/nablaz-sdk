// A Node resolve hook for running src/ under --experimental-strip-types: a relative import with no extension (as
// src/standard-tokens.ts writes "./delegation") resolves to the .ts file. Used by scripts/r11-measure.ts:
//   node --import ./scripts/ts-resolve.mjs --experimental-strip-types scripts/r11-measure.ts ...
import { register } from "node:module";

if (!globalThis.__tsResolveRegistered) {
  globalThis.__tsResolveRegistered = true;
  register(
    "data:text/javascript," +
      encodeURIComponent(`export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx); }
  catch (e) { if (e?.code === "ERR_MODULE_NOT_FOUND" && /^\\.{1,2}\\//.test(spec) && !/\\.[a-z]+$/.test(spec)) return next(spec + ".ts", ctx); throw e; }
}`),
  );
}
