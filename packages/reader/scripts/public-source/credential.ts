// The ingester's own GitHub credential, from its own setting. It is read from nowhere else: without it the ingester does
// not start, and it never falls back to GITHUB_TOKEN, GH_TOKEN or the gh CLI's login, which are a person's. The value is
// never printed.

export const CREDENTIAL_ENV = "NABLAZ_PUBLIC_SOURCE_GITHUB_TOKEN";
/** Settings that hold a person's or a CI job's token. */
export const NOT_OURS = ["GITHUB_TOKEN", "GH_TOKEN"] as const;

export function credential(env: Record<string, string | undefined> = process.env): string {
  const token = env[CREDENTIAL_ENV]?.trim();
  if (!token) throw new Error(`${CREDENTIAL_ENV} is not set: the ingester reads with its own credential only, never with ${NOT_OURS.join(" or ")}`);
  for (const k of NOT_OURS) if (env[k]?.trim() === token) throw new Error(`${CREDENTIAL_ENV} holds the same value as ${k}: the ingester needs a credential of its own`);
  return token;
}
