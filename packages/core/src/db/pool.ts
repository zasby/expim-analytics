import pg from "pg";

// bigint (копейки, id) и numeric из SUM() приводим к number: значения в пределах safe integer.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));
// date оставляем строкой YYYY-MM-DD, чтобы не было сдвигов часового пояса.
pg.types.setTypeParser(1082, (v) => v);

export type Db = pg.Pool | pg.PoolClient;

export function createPool(connectionString = process.env.DATABASE_URL): pg.Pool {
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  return new pg.Pool({ connectionString, max: 10 });
}

// deadlock_detected, serialization_failure: транзакцию безопасно повторить целиком
const RETRYABLE = new Set(["40P01", "40001"]);
const MAX_ATTEMPTS = 5;

/** Транзакция с повтором при взаимоблокировке. fn выполняется заново с нуля. */
export async function withTx<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    let broken: Error | undefined;
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackErr) {
        // соединение в неизвестном состоянии: не возвращаем его в пул, пробрасываем исходную ошибку
        broken = rollbackErr as Error;
        throw err;
      }
      const code = (err as { code?: string }).code;
      if (!code || !RETRYABLE.has(code) || attempt >= MAX_ATTEMPTS) throw err;
      await new Promise((r) => setTimeout(r, 10 * attempt + Math.random() * 20));
    } finally {
      client.release(broken);
    }
  }
}
