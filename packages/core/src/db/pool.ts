import pg from "pg";

// bigint (копейки, id) и numeric из SUM() приводим к number: значения в пределах safe integer.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));
// date оставляем строкой YYYY-MM-DD, чтобы не было сдвигов часового пояса.
pg.types.setTypeParser(1082, (v) => v);

export function createPool(connectionString = process.env.DATABASE_URL): pg.Pool {
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  return new pg.Pool({ connectionString, max: 10 });
}

export { withTx, type Db } from "./tx.js";
