import "../src/env.js";
import pg from "pg";
import { createPool, migrate } from "@expim/core";

// отдельная БД: тесты ядра и API могут идти параллельно (pnpm -r test)
export const API_TEST_DB = "postgres://expim:expim@localhost:5440/expim_api_test";

export default async function setup() {
  const url = process.env.API_TEST_DATABASE_URL ?? API_TEST_DB;
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  const db = new URL(url).pathname.slice(1);
  const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [db]);
  if (!rowCount) await client.query(`CREATE DATABASE "${db}"`);
  await client.end();

  const pool = createPool(url);
  await migrate(pool, { reset: true });
  await pool.end();
}
