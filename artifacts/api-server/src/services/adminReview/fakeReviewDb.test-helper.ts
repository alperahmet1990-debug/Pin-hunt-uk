/**
 * Test-only stand-in for the Supabase client, enough for the review lanes:
 * select (with count / head), eq, neq, in (also on an embedded table, e.g.
 * "board_scans.status"), not(col, "is", null), or("a.is.null,a.neq.x"),
 * order, range, limit, maybeSingle, and storage.createSignedUrls.
 */
type Row = Record<string, unknown>;

const get = (r: Row, col: string): unknown =>
  col.includes(".") ? (r[col.split(".")[0]] as Row | undefined)?.[col.split(".")[1]] : r[col];

export function createReviewDb(tables: Record<string, Row[]>, opts: { failTables?: string[] } = {}) {
  const queries: string[] = [];
  function from(table: string) {
    queries.push(table);
    const filters: Array<(r: Row) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let count = false;
    let head = false;
    let start = 0;
    let end = Infinity;
    const run = () => {
      if (opts.failTables?.includes(table)) return { data: null, error: { message: `${table} unavailable` }, count: null };
      let rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      for (const { col, asc } of [...orders].reverse()) {
        rows = [...rows].sort((a, b) => {
          const x = get(a, col), y = get(b, col);
          if (x === y) return 0;
          if (x === null || x === undefined) return 1;
          if (y === null || y === undefined) return -1;
          return (String(x) < String(y) ? -1 : 1) * (asc ? 1 : -1);
        });
      }
      const total = rows.length;
      const page = rows.slice(start, end === Infinity ? undefined : end + 1);
      return { data: head ? null : page.map((r) => ({ ...r })), error: null, count: count ? total : null };
    };
    const q = {
      select(_cols?: string, o?: { count?: string; head?: boolean }) { count = !!o?.count; head = !!o?.head; return q; },
      eq(col: string, v: unknown) { filters.push((r) => get(r, col) === v); return q; },
      neq(col: string, v: unknown) { filters.push((r) => get(r, col) !== null && get(r, col) !== undefined && get(r, col) !== v); return q; },
      gte(col: string, v: unknown) { filters.push((r) => get(r, col) !== null && get(r, col) !== undefined && String(get(r, col)) >= String(v)); return q; },
      in(col: string, vs: unknown[]) { filters.push((r) => vs.includes(get(r, col))); return q; },
      not(col: string, op: string, v: unknown) {
        if (op === "like") { filters.push((r) => !likeMatch(get(r, col), String(v))); return q; }
        if (op !== "is" || v !== null) throw new Error("fake: only not(col, 'is', null) and not(col, 'like', p)");
        filters.push((r) => get(r, col) !== null && get(r, col) !== undefined);
        return q;
      },
      like(col: string, p: string) { filters.push((r) => likeMatch(get(r, col), p)); return q; },
      or(expr: string) {
        const parts = expr.split(",").map((p) => {
          const [col, op, ...rest] = p.split(".");
          const val = rest.join(".");
          if (op === "is" && val === "null") return (r: Row) => get(r, col) === null || get(r, col) === undefined;
          if (op === "neq") return (r: Row) => get(r, col) !== null && get(r, col) !== undefined && get(r, col) !== val;
          throw new Error(`fake: unsupported or() part ${p}`);
        });
        filters.push((r) => parts.some((f) => f(r)));
        return q;
      },
      order(col: string, o?: { ascending?: boolean }) { orders.push({ col, asc: o?.ascending !== false }); return q; },
      range(a: number, b: number) { start = a; end = b; return q; },
      limit(n: number) { end = start + n - 1; return q; },
      maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then<T>(resolve: (v: ReturnType<typeof run>) => T, reject?: (e: unknown) => T) {
        try { return Promise.resolve(resolve(run())); } catch (e) { return reject ? Promise.resolve(reject(e)) : Promise.reject(e); }
      },
    };
    return q;
  }
  const signed: Array<{ bucket: string; paths: string[] }> = [];
  return {
    queries,
    signed,
    from,
    storage: {
      from: (bucket: string) => ({
        createSignedUrls: async (paths: string[]) => {
          signed.push({ bucket, paths });
          return { data: paths.map((p) => ({ path: p, signedUrl: `https://signed.test/${bucket}/${p}` })), error: null };
        },
      }),
    },
  };
}

/** Postgres LIKE: % is any run of characters, _ one character. */
function likeMatch(value: unknown, pattern: string): boolean {
  if (typeof value !== "string") return false;
  const re = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".")}$`, "s");
  return re.test(value);
}
