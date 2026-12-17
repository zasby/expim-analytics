import { PGlite, types } from "@electric-sql/pglite";
import type pg from "pg";

/**
 * Адаптер PGlite (Postgres в WASM) под интерфейс pg.Pool, которым пользуется ядро.
 * У PGlite одно соединение, поэтому транзакции сериализуются мьютексом: connect() держит
 * соединение до release(), а запросы вне транзакции ждут своей очереди.
 */
export function createPglitePool(db: PGlite): pg.Pool {
  let tail: Promise<void> = Promise.resolve();
  const acquire = () => {
    let release!: () => void;
    const prev = tail;
    tail = new Promise<void>((r) => (release = r));
    return prev.then(() => release);
  };

  const run = async (sql: string, params?: unknown[]) => {
    const res = await db.query(sql, params as unknown[] | undefined);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length, fields: res.fields };
  };

  const pool = {
    async query(sql: string, params?: unknown[]) {
      const release = await acquire();
      try {
        return await run(sql, params);
      } finally {
        release();
      }
    },
    async connect() {
      const release = await acquire();
      let released = false;
      return {
        query: (sql: string, params?: unknown[]) => run(sql, params),
        release: () => {
          if (!released) {
            released = true;
            release();
          }
        },
      };
    },
    async end() {},
  };
  return pool as unknown as pg.Pool;
}

/** Те же правила разбора типов, что у серверного пула (packages/core/src/db/pool.ts). */
export const PGLITE_PARSERS = {
  [types.INT8]: (v: string) => Number(v),
  [types.NUMERIC]: (v: string) => Number(v),
  [types.DATE]: (v: string) => v,
};
