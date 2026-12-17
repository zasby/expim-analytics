import "../scripts/env.js";
import { createPool } from "../src/db/pool.js";
import { migrate } from "../src/db/migrate.js";

export default async function setup() {
  const pool = createPool(process.env.TEST_DATABASE_URL);
  await migrate(pool, { reset: true });
  await pool.end();
}
