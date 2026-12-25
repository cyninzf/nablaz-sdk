// The rolling window: 720 GH Archive hours (30 days) ending at the newest hour published. GH Archive names hours
// without zero padding: 2026-12-19-0 ... 2026-12-19-23.

export const WINDOW_HOURS = 720;

/** GH Archive's file name (without .json.gz) for the UTC hour starting at `t`. */
export function hourName(t: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}-${t.getUTCHours()}`;
}

/** The UTC hour start of `t`. */
export function floorHour(t: Date): Date {
  const d = new Date(t);
  d.setUTCMinutes(0, 0, 0);
  return d;
}

/** The `n` hour names ending at (and including) the hour `last`, oldest first. */
export function windowHours(last: Date, n = WINDOW_HOURS): string[] {
  const end = floorHour(last).getTime();
  return Array.from({ length: n }, (_, i) => hourName(new Date(end - (n - 1 - i) * 3_600_000)));
}

/** The window's bounds: from the first hour's start to the last hour's end (exclusive), ISO UTC. */
export function windowBounds(last: Date, n = WINDOW_HOURS): { from: string; to: string } {
  const end = floorHour(last).getTime() + 3_600_000;
  return { from: new Date(end - n * 3_600_000).toISOString(), to: new Date(end).toISOString() };
}

/** True when the ISO time `t` falls inside the window ending at hour `last`. */
export function inWindow(t: string, last: Date, n = WINDOW_HOURS): boolean {
  const b = windowBounds(last, n);
  return t >= b.from && t < b.to;
}
