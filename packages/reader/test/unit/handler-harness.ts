// A minimal stand-in for Ponder's runtime, so a test can run a real indexing handler (src/external.ts, src/index.ts)
// over a recorded receipt and read back the rows it stored. Only what the handlers use: ponder.on, context.chain,
// context.client.getTransactionReceipt, and context.db's insert/values/onConflictDoNothing, find, update/set.

type Row = Record<string, any>;
export const handlers = new Map<string, (x: { event: any; context: any }) => Promise<void>>();
export const ponder = { on: (name: string, f: (x: { event: any; context: any }) => Promise<void>) => void handlers.set(name, f) };

export function memoryDb() {
  const tables = new Map<object, Map<string, Row>>();
  const of = (t: object) => tables.get(t) ?? (tables.set(t, new Map()), tables.get(t)!);
  const db = {
    insert: (t: object) => ({
      values: (v: Row) => {
        const put = (ignore: boolean) => {
          const m = of(t);
          if (m.has(v.id)) {
            if (ignore) return;
            throw new Error(`duplicate primary key ${v.id}`);
          }
          m.set(v.id, { ...v });
        };
        // Ponder's insert is awaited directly or after onConflictDoNothing(); both forms are supported.
        const p: any = Promise.resolve().then(() => put(false));
        p.catch(() => {});
        let settled = false;
        return {
          onConflictDoNothing: () => ((settled = true), Promise.resolve().then(() => put(true))),
          then: (a: any, b: any) => (settled ? Promise.resolve().then(a, b) : p.then(a, b)),
        };
      },
    }),
    find: async (t: object, k: { id: string }) => of(t).get(k.id) ?? null,
    update: (t: object, k: { id: string }) => ({
      set: async (v: Row) => {
        const r = of(t).get(k.id);
        if (!r) throw new Error(`no row ${k.id}`);
        of(t).set(k.id, { ...r, ...v });
      },
    }),
  };
  return { db, rows: (t: object) => [...of(t).values()] };
}
