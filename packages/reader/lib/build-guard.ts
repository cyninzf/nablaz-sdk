// The spend guard of an index build (scripts/reader-start.sh, READER_BUILD_BUDGET_UNITS). Every request of the metered
// RPC legs passes through it on 127.0.0.1. It adds up the provider's compute units by method, and it stops the build
// for good before the total would pass the budget. If it cannot count, it stops the build too.
//
// The total lives in the build's own database and covers the whole build, over every restart. Units are reserved there
// BEFORE a request is sent, so a hard kill can only leave the stored total too high, by at most RESERVE_UNITS.
// Kept outside src/ so it does not move Ponder's build id (scripts/bid.mjs).

/** Compute units per request, from the provider's public price list (read 2026-12-27). A method that is not here has no
 *  known price: the guard stops instead of guessing. */
export const UNIT_COST: Readonly<Record<string, number>> = {
  eth_chainId: 0,
  eth_syncing: 0,
  net_version: 0,
  eth_blockNumber: 10,
  eth_getBalance: 20,
  eth_getBlockByHash: 20,
  eth_getBlockByNumber: 20,
  eth_getBlockReceipts: 20,
  eth_getCode: 20,
  eth_getStorageAt: 20,
  eth_getTransactionByHash: 20,
  eth_getTransactionCount: 20,
  eth_getTransactionReceipt: 20,
  eth_call: 26,
  debug_traceTransaction: 40,
  eth_getLogs: 60,
};

/** Units reserved in the database at a time: one write per 1,000 eth_getLogs. */
export const RESERVE_UNITS = 60_000;
const REACHED = "the budget is reached";
/** Waits between tries to save the total. */
const RETRY_MS = [1_000, 2_000, 4_000, 8_000];
/** Starts in a row on the same build checkpoint before the guard stops for good. */
export const MAX_STARTS_WITHOUT_PROGRESS = 3;

/** `mark` is new at every save: it tells this guard's own save from another writer's. */
export type Saved = { mark: string; reserved: number; byMethod: Record<string, number>; checkpoint: string | null; starts: number };
export interface Store {
  /** The stored state, or null for a build that has not counted yet. */
  load(): Promise<Saved | null>;
  /** Replaces the state whose mark is `previous` (null: none yet); throws if another writer changed it. */
  save(previous: string | null, next: Saved): Promise<void>;
  /** The build's own last saved position, or null before the first. */
  checkpoint(): Promise<string | null>;
}

/** The build stops and stays stopped. The message says why, and never holds an address. */
export class BuildStop extends Error {}

/** The budget setting as whole units; anything else is a setting the guard cannot count against. */
export function parseBudget(raw: string | undefined): number {
  if (raw === undefined || !/^\d{1,15}$/.test(raw)) throw new BuildStop("the budget is not a whole number of units");
  return Number(raw);
}

/** The methods of one JSON-RPC body, a batch included. */
export function methodsOf(body: string): string[] {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    throw new BuildStop("a request is not JSON, so it cannot be counted");
  }
  const calls = Array.isArray(j) ? j : [j];
  return calls.map((c) => {
    const m = (c as { method?: unknown } | null)?.method;
    if (typeof m !== "string") throw new BuildStop("a request names no method, so it cannot be counted");
    return m;
  });
}

const site = (url: string) => new URL(url).hostname.split(".").slice(-2).join(".");
/** The metered provider must be on the metered legs only: on any other leg its requests would not be counted. */
export function checkLegs(metered: Record<string, string>, others: Record<string, string>): void {
  let sites: Set<string>;
  try {
    sites = new Set(Object.values(metered).map(site));
    for (const [name, url] of Object.entries(others)) {
      if (sites.has(site(url))) throw new BuildStop(`${name} uses the metered provider, so its requests would not be counted`);
    }
  } catch (e) {
    if (e instanceof BuildStop) throw e;
    throw new BuildStop("an RPC setting is not a URL");
  }
}

export class Guard {
  private counted = 0;
  private reserved = -1;
  private mark: string | null = null;
  private byMethod: Record<string, number> = {};
  private position: { checkpoint: string | null; starts: number } = { checkpoint: null, starts: 0 };
  private saving: Promise<void> | null = null;
  private ended: BuildStop | null = null;
  private readonly store: Store;
  readonly budget: number;

  constructor(store: Store, budget: number) {
    this.store = store;
    this.budget = budget;
  }

  /** Loads the total and writes it back once, so a database that cannot be written stops the build before any request. */
  async open(): Promise<void> {
    await this.counting(async () => {
      const s = await this.store.load();
      this.reserved = s?.reserved ?? -1;
      this.mark = s?.mark ?? null;
      this.counted = s?.reserved ?? 0;
      this.byMethod = { ...s?.byMethod };
      this.position = { checkpoint: s?.checkpoint ?? null, starts: s?.starts ?? 0 };
      if (this.counted >= this.budget) return;
      const now = await this.store.checkpoint();
      const starts = s && now === this.position.checkpoint ? this.position.starts + 1 : 1;
      const stuck = starts > MAX_STARTS_WITHOUT_PROGRESS;
      // Stopping resets the count, so a start by hand gets its own tries.
      this.position = { checkpoint: now, starts: stuck ? 0 : starts };
      await this.write(this.counted);
      if (stuck) throw new BuildStop(`${MAX_STARTS_WITHOUT_PROGRESS} starts in a row made no progress`);
    });
    if (this.counted >= this.budget) throw this.end(this.reached());
  }

  /** Counts one request, before it is sent. Throws BuildStop when it must not be sent. */
  async charge(methods: readonly string[]): Promise<void> {
    if (this.ended) throw this.ended;
    let cost = 0;
    for (const m of methods) {
      const c = Object.hasOwn(UNIT_COST, m) ? UNIT_COST[m]! : undefined;
      if (c === undefined) throw this.end(new BuildStop(`${m.slice(0, 60)} has no known price, so it cannot be counted`));
      cost += c;
    }
    if (this.counted + cost > this.budget) throw this.end(this.reached());
    this.counted += cost;
    for (const m of methods) this.byMethod[m] = (this.byMethod[m] ?? 0) + 1;
    while (this.counted > this.reserved) {
      this.saving ??= this.counting(() => this.write(Math.min(this.budget, this.counted + RESERVE_UNITS))).finally(() => (this.saving = null));
      await this.saving;
    }
    if (this.ended) throw this.ended;
  }

  /** Writes the last total: the exact one, or the whole budget when it is what stopped the build, so that a later start
   *  sends nothing at all. The caller sends nothing after it. */
  async close(): Promise<void> {
    await this.saving?.catch(() => {});
    await this.write(this.ended?.message === REACHED ? Math.max(this.budget, this.counted) : this.counted);
  }

  summary(): string {
    const by = Object.entries(this.byMethod).sort((a, b) => b[1] - a[1]).map(([m, n]) => `${m} ${n}`).join(", ");
    return `counted ${this.counted} of ${this.budget} units (${by || "no requests yet"})`;
  }

  private reached = () => new BuildStop(REACHED);
  private end(e: BuildStop): BuildStop {
    return (this.ended ??= e);
  }
  /** Saves the total. A database that is away for a moment is asked again, about 15 s in all, while every request waits. */
  private async write(total: number): Promise<void> {
    const next: Saved = { mark: crypto.randomUUID(), reserved: total, byMethod: { ...this.byMethod }, ...this.position };
    for (let i = 0; ; i++) {
      try {
        await this.store.save(this.mark, next);
        break;
      } catch (e) {
        if (i === RETRY_MS.length) throw e;
        await new Promise((r) => setTimeout(r, RETRY_MS[i]));
        // The failed save may have been stored all the same.
        if ((await this.store.load().catch(() => null))?.mark === next.mark) break;
      }
    }
    this.reserved = total;
    this.mark = next.mark;
  }
  /** A database step: any failure of it means the count is not safe. */
  private async counting(f: () => Promise<void>): Promise<void> {
    try {
      await f();
    } catch (e) {
      throw this.end(e instanceof BuildStop ? e : new BuildStop("the count could not be read or saved"));
    }
  }
}

type Query = (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** The store in the build's own database: one row in its own schema, beside the build's. */
export function databaseStore(query: Query, buildSchema: string): Store {
  if (!/^[a-z0-9_-]{1,45}$/.test(buildSchema)) throw new BuildStop("the build's schema name is not usable");
  return {
    async load() {
      await query("create schema if not exists nablaz_build");
      await query("create table if not exists nablaz_build.spend (id int primary key check (id = 1), mark text not null, reserved bigint not null, by_method jsonb not null, checkpoint text, starts int not null, updated_at timestamptz not null default now())");
      const r = (await query("select mark, reserved::text, by_method::text, checkpoint, starts from nablaz_build.spend where id = 1")).rows[0];
      if (!r) return null;
      const reserved = Number(r.reserved);
      if (!Number.isSafeInteger(reserved) || reserved < 0) throw new Error("the stored total is not a number of units");
      return { mark: String(r.mark), reserved, byMethod: JSON.parse(String(r.by_method)), checkpoint: (r.checkpoint as string | null) ?? null, starts: Number(r.starts) };
    },
    async save(previous, next) {
      const v = [next.mark, next.reserved, JSON.stringify(next.byMethod), next.checkpoint, next.starts];
      const r =
        previous === null
          ? await query("insert into nablaz_build.spend (id, mark, reserved, by_method, checkpoint, starts) values (1, $1, $2, $3, $4, $5) on conflict do nothing returning id", v)
          : await query("update nablaz_build.spend set mark = $1, reserved = $2, by_method = $3, checkpoint = $4, starts = $5, updated_at = now() where id = 1 and mark = $6 returning id", [...v, previous]);
      if (r.rows.length !== 1) throw new Error("another writer changed the total");
    },
    async checkpoint() {
      const t = `"${buildSchema}"."_ponder_checkpoint"`;
      if (!(await query("select to_regclass($1)::text as t", [t])).rows[0]?.t) return null;
      return ((await query(`select string_agg(chain_id || ':' || safe_checkpoint, ',' order by chain_id) as c from ${t}`)).rows[0]?.c as string | null) ?? null;
    },
  };
}
